// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { z } from 'zod';
import { getConfig } from '../utils';
import {
  callApi,
  globalApiPaths,
  projectApiPaths,
  revalidateChangeSetSummary,
} from '../swr';
import { store } from '../store';
import {
  refreshOnChangeSetEvent,
  refreshOnProjectUpdated,
  type ChangeSetEvent,
} from '../api/changesets';
import {
  ProjectEventsContext,
  type CardUpdatedEvent,
  type PresenceEntry,
} from './ProjectEventsContext';

const STALE_PRESENCE_MS = 10_000;
const RECONNECT_BACKOFF_MS = 3_000;
// Matches the server's presence lease, so a stale tab and an expired
// presence lapse together.
const WATCHDOG_MS = 90_000;

const entrySchema = z.object({
  userId: z.string(),
  userName: z.string(),
  mode: z.enum(['viewing', 'editing']),
});
const readySchema = z.object({
  connectionId: z.string(),
});
const presenceSchema = z.object({
  cardKey: z.string(),
  users: z.array(entrySchema),
});
const cardUpdatedSchema = z.object({
  cardKey: z.string(),
  userId: z.string().optional(),
  userName: z.string().optional(),
  agentName: z.string().optional(),
});
const changeSetUpdatedSchema = z.object({
  id: z.string(),
  action: z.enum([
    'started',
    'activated',
    'deactivated',
    'updating',
    'updated',
    'stopped',
    'reviewed',
    'reverted',
    'merged',
    'discarded',
    'closed',
  ]),
  at: z.string(),
  progress: z
    .object({
      step: z.number(),
      steps: z.number(),
      op: z.any().optional(),
    })
    .optional(),
  userId: z.string().optional(),
  userName: z.string().optional(),
});
// A bulk write in a changeset sends one event per card; its burst becomes
// one read of the changeset's summary.
const SUMMARY_DELAY_MS = 50;

function parseData(event: MessageEvent): unknown {
  try {
    return JSON.parse(event.data);
  } catch {
    return undefined;
  }
}

/**
 * Follows the events of the scope the user is in: the project, or one of
 * its changesets. In a changeset, card changes and presence come from the
 * changeset's stream, and the lifecycle of the changesets and the moves of
 * the project from the project's.
 * @param changeSetId The changeset the user is in, if any.
 * @param enabled False while the changeset is not known to be open.
 */
export function ProjectEventsProvider({
  projectPrefix,
  changeSetId,
  enabled = true,
  children,
}: {
  projectPrefix?: string;
  changeSetId?: string;
  enabled?: boolean;
  children: ReactNode;
}) {
  const [presence, setPresence] = useState<Record<string, PresenceEntry[]>>({});
  const [disconnected, setDisconnected] = useState(false);
  const cardListeners = useRef(new Set<(event: CardUpdatedEvent) => void>());
  const changeSetListeners = useRef(new Set<(event: ChangeSetEvent) => void>());
  const desired = useRef({
    cardKey: null as string | null,
    mode: 'viewing' as PresenceEntry['mode'],
    token: {},
  });
  const sendRef = useRef<() => void>(() => {});
  // What the project's stream does with lifecycle events, while the
  // workspace stream is the project's own.
  const lifecycleRef = useRef<
    | {
        onChangeSet: (event: MessageEvent) => void;
        onProjectUpdated: () => void;
      }
    | undefined
  >(undefined);
  const { staticMode } = getConfig();

  const subscribeToCardUpdates = useCallback(
    (listener: (event: CardUpdatedEvent) => void) => {
      cardListeners.current.add(listener);
      return () => {
        cardListeners.current.delete(listener);
      };
    },
    [],
  );

  const subscribeToChangeSetEvents = useCallback(
    (listener: (event: ChangeSetEvent) => void) => {
      changeSetListeners.current.add(listener);
      return () => {
        changeSetListeners.current.delete(listener);
      };
    },
    [],
  );

  // The changesets' lifecycle and the moves of the project, which the
  // project's stream tells.
  useEffect(() => {
    if (staticMode || !projectPrefix || !enabled) return;
    const onChangeSet = (event: MessageEvent) => {
      const parsed = changeSetUpdatedSchema.safeParse(parseData(event));
      if (!parsed.success) return;
      refreshOnChangeSetEvent(projectPrefix, parsed.data);
      for (const listener of changeSetListeners.current) listener(parsed.data);
    };
    const onProjectUpdated = () => void refreshOnProjectUpdated(projectPrefix);
    // In the project, its stream is the one below; in a changeset, the
    // project's stream is followed for these alone.
    if (!changeSetId) {
      lifecycleRef.current = { onChangeSet, onProjectUpdated };
      return () => {
        lifecycleRef.current = undefined;
      };
    }
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const open = () => {
      const current = new EventSource(
        projectApiPaths(projectPrefix, null).events(),
      );
      source = current;
      current.addEventListener('changeset.updated', onChangeSet);
      current.addEventListener('project.updated', onProjectUpdated);
      current.addEventListener('error', () => {
        // The browser retries a dropped stream itself, but not one that
        // ended with an error status.
        if (current.readyState !== EventSource.CLOSED || disposed) return;
        current.close();
        retry = setTimeout(open, RECONNECT_BACKOFF_MS);
      });
    };
    open();
    return () => {
      disposed = true;
      clearTimeout(retry);
      source?.close();
    };
  }, [projectPrefix, changeSetId, enabled, staticMode]);

  // In a changeset, a write by anyone, also by an agent, changes what the
  // review counts.
  useEffect(() => {
    if (!projectPrefix || !changeSetId || !enabled) return;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const onCardWrite = () => {
      clearTimeout(refresh);
      refresh = setTimeout(
        () => void revalidateChangeSetSummary(projectPrefix, changeSetId),
        SUMMARY_DELAY_MS,
      );
    };
    const listeners = cardListeners.current;
    listeners.add(onCardWrite);
    return () => {
      clearTimeout(refresh);
      listeners.delete(onCardWrite);
    };
  }, [projectPrefix, changeSetId, enabled]);

  const reportPresence = useCallback(
    (cardKey: string | null, mode: PresenceEntry['mode']) => {
      const token = {};
      desired.current = { cardKey, mode, token };
      queueMicrotask(() => sendRef.current());
      return () => {
        if (desired.current.token !== token) return;
        desired.current = { cardKey: null, mode: 'viewing', token: {} };
        queueMicrotask(() => {
          sendRef.current();
          // Skip if a mode-only change already redeclared this same card.
          if (cardKey && desired.current.cardKey !== cardKey) {
            setPresence((previous) => {
              const next = { ...previous };
              delete next[cardKey];
              return next;
            });
          }
        });
      };
    },
    [],
  );

  useEffect(() => {
    if (staticMode) return;
    if (!projectPrefix || !enabled) return;
    const apiPaths = projectApiPaths(projectPrefix, changeSetId ?? null);
    let source: EventSource | undefined;
    let connectionId: string | undefined;
    let sequence = 0;
    let disposed = false;
    let expired = false;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    const send = () => {
      if (!connectionId || disposed) return;
      const { cardKey, mode } = desired.current;
      // Monotonic sequence numbers make delayed HTTP requests harmless.
      void callApi(apiPaths.presence(), 'PUT', {
        connectionId,
        sequence: ++sequence,
        cardKey,
        mode,
      }).catch(() => {});
    };
    sendRef.current = send;

    const open = () => {
      const current = new EventSource(apiPaths.events());
      source = current;
      clearTimeout(staleTimer);
      staleTimer = undefined;
      const stale = () => disposed || source !== current;
      const armWatchdog = () => {
        setDisconnected(false);
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          if (stale()) return;
          // EventSource itself never reports a silent drop, so this is the
          // only point that ever learns to retry; give it a fresh attempt.
          setDisconnected(true);
          close();
          reopen();
        }, WATCHDOG_MS);
      };
      current.addEventListener('ready', (event) => {
        if (stale()) return;
        const parsed = readySchema.safeParse(parseData(event));
        if (!parsed.success) return;
        clearTimeout(staleTimer);
        staleTimer = undefined;
        connectionId = parsed.data.connectionId;
        setPresence({});
        armWatchdog();
        send();
      });
      current.addEventListener('hb', () => {
        if (stale()) return;
        armWatchdog();
        // Renewal rides the heartbeat: no stream, no renewal, so presence
        // cannot outlive the connection it describes.
        if (desired.current.cardKey) send();
      });
      current.addEventListener('presence.updated', (event) => {
        if (stale()) return;
        const parsed = presenceSchema.safeParse(parseData(event));
        if (!parsed.success) return;
        const { cardKey, users } = parsed.data;
        setPresence((previous) => {
          const next = { ...previous };
          if (users.length) next[cardKey] = users;
          else delete next[cardKey];
          return next;
        });
      });
      current.addEventListener('card.updated', (event) => {
        if (stale()) return;
        const parsed = cardUpdatedSchema.safeParse(parseData(event));
        if (!parsed.success) return;
        for (const listener of cardListeners.current) listener(parsed.data);
      });
      current.addEventListener('changeset.updated', (event) => {
        if (stale()) return;
        lifecycleRef.current?.onChangeSet(event);
      });
      current.addEventListener('project.updated', () => {
        if (stale()) return;
        lifecycleRef.current?.onProjectUpdated();
      });
      current.addEventListener('error', () => {
        if (stale()) return;
        connectionId = undefined;
        if (current.readyState === EventSource.CLOSED) {
          // The browser reaches CLOSED only on a fatal status (e.g. 401) and
          // will not retry on its own; probe auth so a real expiry surfaces
          // the existing session-expired banner, and otherwise reconnect.
          close();
          void callApi(globalApiPaths.user(), 'GET')
            .catch(() => {})
            .then(() => {
              // A 401 raises the session-expired banner from inside callApi,
              // which today never settles this promise. Check anyway, so an
              // expired session still cannot reconnect if that ever changes.
              if (store.getState().session.sessionExpired) {
                expired = true;
                return;
              }
              if (!disposed) setTimeout(reopen, RECONNECT_BACKOFF_MS);
            });
          return;
        }
        // A blip is advisory, not a fact: keep last-known presence until this
        // elapses with no ready.
        staleTimer ??= setTimeout(() => {
          staleTimer = undefined;
          if (stale()) return;
          setPresence({});
        }, STALE_PRESENCE_MS);
      });
    };

    const close = () => {
      source?.close();
      source = undefined;
      connectionId = undefined;
    };
    const reopen = () => {
      if (!source && !disposed && !expired) open();
    };

    open();
    window.addEventListener('pagehide', close);
    window.addEventListener('pageshow', reopen);
    return () => {
      disposed = true;
      close();
      sendRef.current = () => {};
      clearTimeout(staleTimer);
      clearTimeout(watchdog);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('pageshow', reopen);
    };
  }, [projectPrefix, changeSetId, enabled, staticMode]);

  return (
    <ProjectEventsContext.Provider
      value={{
        presence,
        disconnected,
        reportPresence,
        subscribeToCardUpdates,
        subscribeToChangeSetEvents,
      }}
    >
      {children}
    </ProjectEventsContext.Provider>
  );
}
