// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ProjectAction } from '@cyberismo/model';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import useSWR, { SWRConfig, mutate, useSWRConfig } from 'swr';
import { initConfig } from '@/lib/utils';
import { ProjectEventsProvider } from '@/lib/contexts/ProjectEventsProvider';
import { useCardUpdates } from '@/lib/api/card-updates';
import { CardWriteActionContext } from '@/lib/auth';
import { usePresence } from '@/lib/api/presence';
import { useConnectionStatus } from '@/lib/api/connectionStatus';
import { useSavedDraft } from '@/lib/hooks/savedDraft';
import { globalApiPaths, projectApiPaths } from '@/lib/swr';
import rootReducer from '@/lib/slices';

const currentUser = vi.hoisted(() => ({ id: 'me', name: 'Me' }));
// What the project list says the user may do in TST.
let actions: string[] = [];
// While set, the project list answers once it resolves, with the actions
// of when it was asked.
let listDelay: Promise<void> | undefined;
vi.mock('@/lib/api/user', () => ({ useUser: () => ({ user: currentUser }) }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  readyState: number = FakeEventSource.OPEN;
  close = vi.fn(() => {
    this.readyState = FakeEventSource.CLOSED;
  });
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }
}

const alice = { userId: 'alice', userName: 'Alice', mode: 'editing' } as const;
const bob = { userId: 'bob', userName: 'Bob', mode: 'viewing' } as const;
const fetchMock = vi.fn();

// Loads the app config through the real initConfig, then restores fetchMock.
async function loadConfig(staticMode: boolean) {
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ staticMode })),
  );
  await initConfig();
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(async () => {
  FakeEventSource.instances = [];
  actions = ['project.read', 'cards.write'];
  listDelay = undefined;
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('EventSource', FakeEventSource);
  await loadConfig(false);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve));
  await mutate(() => true, undefined, { revalidate: false });
  vi.unstubAllGlobals();
});

function setup(writeAction: ProjectAction = 'cards.write') {
  const store = configureStore({ reducer: rootReducer });
  let saved = 'Saved';
  const fetcher = vi.fn<(key: string) => Promise<unknown>>(async (key) => {
    if (key !== globalApiPaths.projects()) return saved;
    const listed = actions;
    await listDelay;
    return {
      projects: [{ prefix: 'TST', name: 'Test', actions: listed }],
      actions: [],
      multiProject: false,
    };
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <SWRConfig value={{ fetcher, dedupingInterval: 0 }}>
        <ProjectEventsProvider projectPrefix="TST">
          <CardWriteActionContext.Provider value={writeAction}>
            {children}
          </CardWriteActionContext.Provider>
        </ProjectEventsProvider>
      </SWRConfig>
    </Provider>
  );
  const hook = renderHook(
    ({ card, mode }: { card: string; mode: 'viewing' | 'editing' }) => {
      const presence = usePresence(card, mode);
      useCardUpdates(card, mode, 'TST');
      const { data } = useSWR<string>(`/api/workspaces/TST/cards/${card}`);
      const { data: content } = useSWR<string>(
        `/api/workspaces/TST/cards/${card}/content`,
      );
      useSWR<string>(`/api/workspaces/TST/cards/${card}/source`);
      useSWR<string>(projectApiPaths('TST').tree());
      // Another card the page shows, as a cross-card field macro does.
      useSWR<string>(projectApiPaths('TST').card('TST_2'));
      useSWR<string>(projectApiPaths('TST').cardContent('TST_2'));
      const [draft, setDraft] = useSavedDraft(data ?? '');
      const { cache } = useSWRConfig();
      return { presence, data, content, draft, setDraft, cache };
    },
    {
      wrapper,
      initialProps: { card: 'TST_1', mode: 'viewing' as 'viewing' | 'editing' },
    },
  );
  return {
    hook,
    fetcher,
    source: FakeEventSource.instances.at(-1)!,
    notifications: () => store.getState().notifications.notifications,
    setSaved: (value: string) => {
      saved = value;
    },
  };
}

// What the stream opens with: the actions the project list gives.
const ready = (connectionId: string) => ({ connectionId, actions });
const lastBody = () => JSON.parse(fetchMock.mock.calls.at(-1)![1].body);
const loaded = (hook: {
  result: { current: { data?: string; content?: string } };
}) => `${hook.result.current.data}/${hook.result.current.content}`;
// Drains a promise chain of unknown depth without depending on real time.
async function flushPromises() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('project events and presence', () => {
  it('keeps one connection through card and editing changes', async () => {
    const { hook, source } = setup();
    act(() => source.emit('ready', ready('one')));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());

    hook.rerender({ card: 'TST_2', mode: 'editing' });
    await waitFor(() =>
      expect(lastBody()).toMatchObject({
        connectionId: 'one',
        cardKey: 'TST_2',
        mode: 'editing',
      }),
    );
    const sequences = fetchMock.mock.calls.map(
      (call) => JSON.parse(call[1].body).sequence,
    );
    expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(source.close).not.toHaveBeenCalled();

    hook.unmount();
    expect(source.close).toHaveBeenCalledOnce();
  });

  it('replaces presence snapshots and clears on reconnect or disconnect', async () => {
    const { hook, source } = setup();
    act(() => source.emit('ready', ready('one')));
    act(() =>
      source.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    expect(hook.result.current.presence).toEqual([alice]);

    act(() =>
      source.emit('presence.updated', { cardKey: 'TST_1', users: [bob] }),
    );
    expect(hook.result.current.presence).toEqual([bob]);

    act(() => source.emit('presence.updated', { cardKey: 'TST_1', users: [] }));
    expect(hook.result.current.presence).toEqual([]);

    act(() =>
      source.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    act(() => source.emit('ready', ready('two')));
    expect(hook.result.current.presence).toEqual([]);

    act(() =>
      source.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    act(() => source.emit('error'));
    expect(hook.result.current.presence).toEqual([alice]);

    await act(async () => {});
    fetchMock.mockClear();
    act(() => source.emit('ready', ready('three')));
    await waitFor(() => expect(lastBody().connectionId).toBe('three'));
  });

  it('renews presence on hb while a card is held, and not on a timer', () => {
    vi.useFakeTimers();
    try {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <ProjectEventsProvider projectPrefix="TST">
          {children}
        </ProjectEventsProvider>
      );
      renderHook(() => usePresence('TST_1'), { wrapper });
      const source = FakeEventSource.instances[0];
      act(() => source.emit('ready', ready('one')));
      fetchMock.mockClear();

      act(() => vi.advanceTimersByTime(60_000));
      expect(fetchMock).not.toHaveBeenCalled();

      act(() => source.emit('hb'));
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(lastBody()).toMatchObject({
        connectionId: 'one',
        cardKey: 'TST_1',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps last-known presence through a transient error, clearing only if no ready follows the window', () => {
    vi.useFakeTimers();
    try {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <ProjectEventsProvider projectPrefix="TST">
          {children}
        </ProjectEventsProvider>
      );
      const hook = renderHook(() => usePresence('TST_1'), { wrapper });
      const source = FakeEventSource.instances[0];
      act(() => source.emit('ready', ready('one')));
      act(() =>
        source.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
      );
      expect(hook.result.current).toEqual([alice]);

      act(() => source.emit('error'));
      expect(hook.result.current).toEqual([alice]);
      act(() => vi.advanceTimersByTime(5_000));
      expect(hook.result.current).toEqual([alice]);

      // A ready before the window elapses cancels the pending clear.
      act(() => source.emit('ready', ready('two')));
      act(() =>
        source.emit('presence.updated', { cardKey: 'TST_1', users: [bob] }),
      );
      act(() => vi.advanceTimersByTime(6_000));
      expect(hook.result.current).toEqual([bob]);

      act(() => source.emit('error'));
      act(() => vi.advanceTimersByTime(10_000));
      expect(hook.result.current).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('probes auth on a terminal (CLOSED) error and reopens after a backoff once the session checks out', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <ProjectEventsProvider projectPrefix="TST">
          {children}
        </ProjectEventsProvider>
      );
      renderHook(() => usePresence('TST_1'), { wrapper });
      const source = FakeEventSource.instances[0];
      act(() => source.emit('ready', ready('one')));
      fetchMock.mockClear();

      // A non-CLOSED error (the browser is retrying on its own) triggers
      // neither a probe nor a manual close.
      act(() => source.emit('error'));
      expect(source.close).not.toHaveBeenCalled();
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('/auth/me')),
      ).toBe(false);

      // CLOSED means the browser gave up for good (e.g. a fatal HTTP
      // status); probe auth rather than retrying forever silently.
      source.readyState = FakeEventSource.CLOSED;
      act(() => source.emit('error'));
      expect(source.close).toHaveBeenCalledOnce();
      await flushPromises();
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('/auth/me')),
      ).toBe(true);
      expect(FakeEventSource.instances).toHaveLength(1);

      // The probe (mocked 204, i.e. still authenticated) resolved, so the
      // stream reopens after the backoff instead of staying dead.
      act(() => vi.advanceTimersByTime(3_000));
      expect(FakeEventSource.instances).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reopens after a terminal error whose auth probe shows the session has actually expired', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(
          new Response(null, {
            status: String(url).includes('/auth/me') ? 401 : 204,
          }),
        ),
      );
      const wrapper = ({ children }: { children: ReactNode }) => (
        <ProjectEventsProvider projectPrefix="TST">
          {children}
        </ProjectEventsProvider>
      );
      renderHook(() => usePresence('TST_1'), { wrapper });
      const source = FakeEventSource.instances[0];
      act(() => source.emit('ready', ready('one')));

      source.readyState = FakeEventSource.CLOSED;
      act(() => source.emit('error'));
      expect(source.close).toHaveBeenCalledOnce();

      // The 401 sets the session-expired flag, and reopen() refuses to
      // reconnect a session that cannot be recovered.
      await flushPromises();
      act(() => vi.advanceTimersByTime(60_000));
      expect(FakeEventSource.instances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a left card's stale presence, but not on a same-card mode change", async () => {
    const { hook, source } = setup();
    act(() => source.emit('ready', ready('one')));
    act(() =>
      source.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    expect(hook.result.current.presence).toEqual([alice]);

    hook.rerender({ card: 'TST_1', mode: 'editing' });
    await act(async () => {});
    expect(hook.result.current.presence).toEqual([alice]);

    hook.rerender({ card: 'TST_2', mode: 'editing' });
    await act(async () => {});
    hook.rerender({ card: 'TST_1', mode: 'editing' });
    expect(hook.result.current.presence).toEqual([]);
  });

  it('replaces the connection and clears presence when changing projects', () => {
    let prefix = 'TST';
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ProjectEventsProvider key={prefix} projectPrefix={prefix}>
        {children}
      </ProjectEventsProvider>
    );
    const hook = renderHook(() => usePresence('TST_1'), { wrapper });
    const first = FakeEventSource.instances[0];
    expect(first.url).toBe('/api/workspaces/TST/events');
    act(() => first.emit('ready', ready('one')));
    act(() =>
      first.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    expect(hook.result.current).toEqual([alice]);

    prefix = 'OTHER';
    hook.rerender();
    expect(first.close).toHaveBeenCalledOnce();
    expect(FakeEventSource.instances.at(-1)!.url).toBe(
      '/api/workspaces/OTHER/events',
    );
    expect(hook.result.current).toEqual([]);

    act(() =>
      first.emit('presence.updated', { cardKey: 'TST_1', users: [alice] }),
    );
    expect(hook.result.current).toEqual([]);
  });

  it.each(['viewing', 'editing'] as const)(
    'notifies the %s user about the open card and preserves their draft',
    async (mode) => {
      const { hook, source, fetcher, notifications, setSaved } = setup();
      await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
      hook.rerender({ card: 'TST_1', mode });
      act(() => hook.result.current.setDraft('Unsaved draft'));
      fetcher.mockClear();
      setSaved('Remote edit');

      act(() =>
        source.emit('card.updated', {
          cardKey: 'TST_1',
          userId: 'bob',
          userName: 'Bob',
        }),
      );
      await waitFor(() => expect(hook.result.current.data).toBe('Remote edit'));
      expect(hook.result.current.draft).toBe('Unsaved draft');
      // The other shown card's data too: it can be calculated from this card.
      expect(fetcher.mock.calls.map((call) => call[0]).sort()).toEqual([
        '/api/workspaces/TST/cards/TST_1',
        '/api/workspaces/TST/cards/TST_1/content',
        '/api/workspaces/TST/cards/TST_1/source',
        '/api/workspaces/TST/cards/TST_2',
        '/api/workspaces/TST/cards/TST_2/content',
        '/api/workspaces/TST/tree',
      ]);
      expect(notifications()).toHaveLength(1);
      expect(notifications()[0]).toMatchObject({
        type: mode === 'editing' ? 'warning' : 'info',
        message:
          mode === 'editing'
            ? 'Bob saved changes to this card while you are editing. Your draft is unchanged.'
            : 'Bob updated this card',
      });
    },
  );

  it('refreshes the shown cards for another card, without a toast', async () => {
    const { hook, source, fetcher, notifications } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    fetcher.mockClear();

    // The open card's data and content can show values of the other card.
    act(() =>
      source.emit('card.updated', {
        cardKey: 'TST_2',
        userId: 'bob',
        userName: 'Bob',
      }),
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await flushPromises();
    expect(fetcher.mock.calls.map((call) => call[0]).sort()).toEqual([
      '/api/workspaces/TST/cards/TST_1',
      '/api/workspaces/TST/cards/TST_1/content',
      '/api/workspaces/TST/cards/TST_1/source',
      '/api/workspaces/TST/cards/TST_2',
      '/api/workspaces/TST/cards/TST_2/content',
    ]);
    expect(notifications()).toEqual([]);
  });

  it('refreshes the shown cards once for a burst of updates', async () => {
    const { hook, source, fetcher } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    fetcher.mockClear();

    act(() => {
      for (const cardKey of ['TST_3', 'TST_4', 'TST_5']) {
        source.emit('card.updated', { cardKey, userId: 'bob' });
      }
    });
    // The five mounted card keys, once each.
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  it('keeps a pending refresh when the edit mode changes', async () => {
    const { hook, source, fetcher } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    fetcher.mockClear();

    act(() => source.emit('card.updated', { cardKey: 'TST_3', userId: 'bob' }));
    // Within the refresh delay.
    hook.rerender({ card: 'TST_1', mode: 'editing' });
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith('/api/workspaces/TST/cards/TST_2'),
    );
  });

  it('does not notify for own edits', async () => {
    const { hook, source, notifications, setSaved } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));

    setSaved('My own edit');
    act(() =>
      source.emit('card.updated', {
        cardKey: 'TST_1',
        userId: 'me',
        userName: 'Me',
      }),
    );
    await waitFor(() => expect(hook.result.current.data).toBe('My own edit'));
    expect(notifications()).toEqual([]);
  });

  it('refreshes the open card for a reader without a toast', async () => {
    actions = ['project.read'];
    const { hook, source, notifications, setSaved } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    setSaved('Remote edit');

    act(() =>
      source.emit('card.updated', {
        cardKey: 'TST_1',
        userId: 'bob',
        userName: 'Bob',
      }),
    );
    await waitFor(() => expect(hook.result.current.data).toBe('Remote edit'));
    expect(notifications()).toEqual([]);
  });

  it.each([
    { granted: ['project.read', 'cards.write'], told: false },
    {
      granted: ['project.read', 'cards.write', 'configuration.write'],
      told: true,
    },
  ])(
    'tells who wrote a template card only with configuration.write: $granted',
    async ({ granted, told }) => {
      actions = granted;
      const { hook, source, notifications, setSaved } = setup(
        'configuration.write',
      );
      await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
      setSaved('Remote edit');

      act(() =>
        source.emit('card.updated', {
          cardKey: 'TST_1',
          userId: 'bob',
          userName: 'Bob',
        }),
      );
      await waitFor(() => expect(hook.result.current.data).toBe('Remote edit'));
      expect(notifications()).toHaveLength(told ? 1 : 0);
    },
  );

  it('refreshes for a reader even when the server omits identity', async () => {
    actions = ['project.read'];
    const { hook, source, setSaved } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    setSaved('Remote edit');

    act(() => source.emit('card.updated', { cardKey: 'TST_1' }));
    await waitFor(() => expect(hook.result.current.data).toBe('Remote edit'));
  });

  it('does not open a stream for static exports', async () => {
    await loadConfig(true);
    setup();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('restores the connection after returning from the back-forward cache', () => {
    const { source } = setup();
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(source.close).toHaveBeenCalledOnce();
    act(() => window.dispatchEvent(new Event('pageshow')));
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('flags the stream as disconnected after missing heartbeats, reconnects on its own, and clears once the new stream is ready', () => {
    vi.useFakeTimers();
    try {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <ProjectEventsProvider projectPrefix="TST">
          {children}
        </ProjectEventsProvider>
      );
      const hook = renderHook(() => useConnectionStatus(), { wrapper });
      const source = FakeEventSource.instances[0];
      act(() => source.emit('ready', ready('one')));
      expect(hook.result.current).toBe(false);

      act(() => vi.advanceTimersByTime(90_000));
      expect(hook.result.current).toBe(true);
      expect(source.close).toHaveBeenCalledOnce();
      expect(FakeEventSource.instances).toHaveLength(2);

      const reconnected = FakeEventSource.instances[1];
      act(() => reconnected.emit('ready', ready('two')));
      expect(hook.result.current).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('connects and reconnects without invalidating project data', async () => {
    const { hook, source, fetcher, notifications } = setup();
    await waitFor(() => expect(loaded(hook)).toBe('Saved/Saved'));
    fetcher.mockClear();

    act(() => {
      source.emit('ready', ready('one'));
      source.emit('error');
      source.emit('ready', ready('two'));
    });
    // A reload would start after the events.
    await flushPromises();
    expect(fetcher).not.toHaveBeenCalled();
    expect(notifications()).toEqual([]);

    act(() =>
      source.emit('card.updated', {
        cardKey: 'TST_1',
        userId: 'bob',
        userName: 'Bob',
      }),
    );
    expect(notifications()[0].message).toBe('Bob updated this card');
  });

  describe('what the user may do', () => {
    const listFetches = (fetcher: ReturnType<typeof setup>['fetcher']) =>
      fetcher.mock.calls.filter(([key]) => key === globalApiPaths.projects())
        .length;

    // Sets up with the project list loaded, and forgets that fetch.
    async function loadedList() {
      const parts = setup();
      await waitFor(() => expect(listFetches(parts.fetcher)).toBe(1));
      await flushPromises();
      parts.fetcher.mockClear();
      return parts;
    }

    it('reloads nothing when the stream opens with the listed actions', async () => {
      const { source, fetcher } = await loadedList();
      act(() =>
        source.emit('ready', {
          connectionId: 'one',
          actions: ['project.read', 'cards.write'],
        }),
      );
      await flushPromises();
      expect(listFetches(fetcher)).toBe(0);
    });

    it('reloads a project list still loading when the stream reports actions', async () => {
      let answer!: () => void;
      listDelay = new Promise((resolve) => (answer = resolve));
      const { hook, source, fetcher } = setup();
      await waitFor(() => expect(listFetches(fetcher)).toBe(1));
      // A freeze lands after the list was computed, before it arrives.
      actions = ['project.read'];
      act(() =>
        source.emit('ready', {
          connectionId: 'one',
          actions: ['project.read'],
        }),
      );
      await waitFor(() => expect(listFetches(fetcher)).toBe(2));
      answer();
      await waitFor(() =>
        expect(
          hook.result.current.cache.get(globalApiPaths.projects())?.data,
        ).toMatchObject({ projects: [{ actions: ['project.read'] }] }),
      );
    });

    it('reloads the project list when the stream reconnects with other actions', async () => {
      const { hook, source, fetcher, notifications, setSaved } =
        await loadedList();
      act(() =>
        source.emit('ready', {
          connectionId: 'one',
          actions: ['project.read', 'cards.write'],
        }),
      );
      // A freeze: the server reconnects the stream, and the editor may
      // only read now.
      actions = ['project.read'];
      act(() =>
        source.emit('ready', {
          connectionId: 'two',
          actions: ['project.read'],
        }),
      );
      await waitFor(() => expect(listFetches(fetcher)).toBe(1));
      await flushPromises();

      // Told of a write as a reader is: without a toast.
      setSaved('Remote edit');
      act(() =>
        source.emit('card.updated', {
          cardKey: 'TST_1',
          userId: 'bob',
          userName: 'Bob',
        }),
      );
      await waitFor(() => expect(hook.result.current.data).toBe('Remote edit'));
      expect(notifications()).toEqual([]);
    });
  });
});
