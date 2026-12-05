// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useContext, useEffect, useState } from 'react';
import type { ActorRef } from '@cyberismo/model';
import { ProjectEventsContext } from '@/lib/contexts/ProjectEventsContext';
import { actorKey } from '../changeReview';

/**
 * How long an agent shows as on the card after its last write. Agents do
 * not keep a presence of their own, so a write stands for one, for as long
 * as the presence of a person lasts without being renewed.
 */
export const AGENT_PRESENCE_MS = 90_000;

/** The last write of an agent to a card. */
export interface AgentWrite {
  /** Tells the agents apart: each agent of each person once. */
  key: string;
  /** The person the agent acts for, with the agent. */
  actor: ActorRef & { agent: { name: string } };
  /** ISO 8601 time the app heard of the write. */
  at: string;
}

interface Activity {
  cardKey: string | null;
  /** Oldest first, one for each agent. */
  writes: AgentWrite[];
}

/**
 * The writes that agents make to the card while it is open, as the event
 * stream tells them: the latest of all, and the agents that wrote it
 * lately, which show as on the card. Only those who may see identities
 * hear who wrote, so for others there are none.
 */
export function useAgentActivity(cardKey: string | null): {
  latest?: AgentWrite;
  present: AgentWrite[];
} {
  const { subscribeToCardUpdates } = useContext(ProjectEventsContext);
  const [activity, setActivity] = useState<Activity>({ cardKey, writes: [] });
  const [now, setNow] = useState(() => Date.now());

  // Another card starts with no writes.
  if (activity.cardKey !== cardKey) {
    setActivity({ cardKey, writes: [] });
  }

  useEffect(() => {
    if (!cardKey) return;
    return subscribeToCardUpdates((event) => {
      if (
        event.cardKey !== cardKey ||
        !event.agentName ||
        !event.userId ||
        !event.userName
      ) {
        return;
      }
      const actor = {
        kind: 'user' as const,
        id: event.userId,
        name: event.userName,
        agent: { name: event.agentName },
      };
      const at = Date.now();
      const write = {
        key: actorKey(actor),
        actor,
        at: new Date(at).toISOString(),
      };
      setNow(at);
      setActivity((previous) =>
        previous.cardKey === cardKey
          ? {
              cardKey,
              writes: [
                ...previous.writes.filter((each) => each.key !== write.key),
                write,
              ],
            }
          : previous,
      );
    });
  }, [cardKey, subscribeToCardUpdates]);

  const writes = activity.cardKey === cardKey ? activity.writes : [];
  const present = writes.filter(
    (write) => Date.parse(write.at) + AGENT_PRESENCE_MS > now,
  );

  // Render again when the first agent that shows stops showing.
  const nextExpiry = present.length
    ? Math.min(...present.map((write) => Date.parse(write.at))) +
      AGENT_PRESENCE_MS
    : undefined;
  useEffect(() => {
    if (nextExpiry === undefined) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(nextExpiry - Date.now(), 0),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry]);

  return { latest: writes[writes.length - 1], present };
}
