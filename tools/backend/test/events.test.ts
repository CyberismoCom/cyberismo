// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import type { MockInstance } from 'vitest';
import {
  ChangeSetsUnavailableError,
  ProjectNotFoundError,
  SYSTEM_ACTOR,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import { X_HONO_DISABLE_SSG_HEADER_KEY } from 'hono/ssg';
import type { SSEMessage } from 'hono/streaming';
import type { ChangeEvent, ChangeSetLifecycleEvent } from '@cyberismo/model';
import { createApp } from '../src/app.js';
import type { AuthProvider } from '../src/auth/types.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import { computeLifetimeMs } from '../src/domain/events/lifetime.js';
import { ProjectEvents } from '../src/domain/events/project-events.js';
import type { Delivery } from '../src/domain/events/project-events.js';
import { EventsByProject } from '../src/domain/events/events-by-project.js';
import { UserRole } from '../src/types.js';
import { createTempTestData, cleanupTempTestData } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';
import {
  cancelStreams,
  eventStream,
  nextEvent,
  type EventStream,
} from './helpers/sse.js';

let app: ReturnType<typeof createApp>;
let tempTestDataPath: string;
let ws: Workspace;
let registry: ProjectDirectory;
// Not exported by hono; the env key toSSG sets on the requests it makes.
const SSG_CONTEXT = 'HONO_SSG_CONTEXT';
const base = '/api/projects/decision';

beforeAll(async () => {
  process.argv = [];
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
  registry = directoryOf(ws);
  app = createApp(new MockAuthProvider({ roster: true }), registry);
});
afterEach(async () => {
  await cancelStreams();
  vi.useRealTimers();
});
afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

/** A short window is enough: delivery is synchronous with the write. */
async function noEvent(stream: EventStream, name: string) {
  await expect(nextEvent(stream, name, 300)).rejects.toThrow(`Missing ${name}`);
}

function decode(chunk: ReadableStreamReadResult<Uint8Array>): string {
  return new TextDecoder().decode(chunk.value);
}

async function drainEventNames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string[]> {
  const decoder = new TextDecoder();
  let text = '';
  const names: string[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return names;
    text += decoder.decode(value, { stream: true });
    const blocks = text.split('\n\n');
    text = blocks.pop()!;
    for (const block of blocks) {
      const name = block.match(/^event: (.+)$/m)?.[1];
      if (name) names.push(name);
    }
  }
}

async function connect(user = 'alice', target = app) {
  const response = await target.request(`${base}/events`, {
    headers: { cookie: `mock-user=${user}` },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const stream = eventStream(response);
  const ready = (await nextEvent(stream, 'ready')) as { connectionId: string };
  return { stream, ready };
}

async function presence(
  connectionId: string,
  cardKey: string | null,
  sequence = 1,
  user = 'alice',
  mode = 'viewing',
) {
  return app.request(`${base}/events/presence`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      cookie: `mock-user=${user}`,
    },
    body: JSON.stringify({ connectionId, cardKey, sequence, mode }),
  });
}

async function patch(cardKey: string, body: unknown, user = 'bob') {
  return app.request(`${base}/cards/${cardKey}`, {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      cookie: `mock-user=${user}`,
    },
    body: JSON.stringify(body),
  });
}

/** A synchronous Delivery for ProjectEvents.connect() in tests. */
function testDelivery(target: SSEMessage[] = []): Delivery {
  const send = (message: SSEMessage) => {
    target.push(message);
    return true;
  };
  const close = () => {};
  return {
    send,
    close,
    terminate: (message: SSEMessage) => {
      send(message);
      close();
    },
  };
}

describe('project event stream over HTTP', () => {
  test('a reader joins presence but is never told who is on the card', async () => {
    const { stream: carolStream, ready: carolReady } = await connect('carol');
    const { stream: bobStream, ready: bobReady } = await connect('bob');
    expect(carolReady).toEqual({ connectionId: expect.any(String) });

    expect(
      (await presence(carolReady.connectionId, 'decision_5', 1, 'carol'))
        .status,
    ).toBe(204);
    expect(
      (await presence(bobReady.connectionId, 'decision_5', 1, 'bob')).status,
    ).toBe(204);

    expect(await nextEvent(bobStream, 'presence.updated')).toEqual({
      cardKey: 'decision_5',
      users: [
        { userId: 'mock-user-bob', userName: 'Bob', mode: 'viewing' },
        { userId: 'mock-user-carol', userName: 'Carol', mode: 'viewing' },
      ],
    });
    await noEvent(carolStream, 'presence.updated');
  });

  test('the heartbeat is a named hb event', async () => {
    vi.useFakeTimers();
    const { stream } = await connect();
    vi.advanceTimersByTime(30_000);
    expect(decode(await stream.reader.read())).toBe('event: hb\ndata: \n\n');
  });

  test('connection IDs are bound to their user and invalid cards are rejected', async () => {
    const { ready } = await connect();
    expect(
      (await presence(ready.connectionId, 'decision_5', 1, 'bob')).status,
    ).toBe(404);
    expect((await presence(ready.connectionId, 'missing')).status).toBe(404);
  });

  test('card.updated withholds identity below Editor', async () => {
    const { stream: carolStream, ready: carolReady } = await connect('carol');
    const { stream: bobStream, ready: bobReady } = await connect('bob');
    expect(
      (await presence(carolReady.connectionId, 'decision_5', 1, 'carol'))
        .status,
    ).toBe(204);
    expect(
      (await presence(bobReady.connectionId, 'decision_5', 1, 'bob')).status,
    ).toBe(204);

    const written = {
      content: 'Written content',
      metadata: { title: 'Written content' },
    };
    expect((await patch('decision_5', written, 'alice')).status).toBe(200);
    expect(await nextEvent(carolStream, 'card.updated')).toEqual({
      cardKey: 'decision_5',
    });
    expect(await nextEvent(bobStream, 'card.updated')).toEqual({
      cardKey: 'decision_5',
      userId: 'mock-user-alice',
      userName: 'Alice',
    });
  });

  test('a write no route made reaches the stream as its actor', async () => {
    const { stream, ready } = await connect('bob');
    await presence(ready.connectionId, 'decision_6', 1, 'bob');

    // The test's handle acts as the system.
    await ws.cards.edit('decision_6', 'Written without a route');
    expect(await nextEvent(stream, 'card.updated')).toEqual({
      cardKey: 'decision_6',
      userId: 'cyberismo',
      userName: 'Cyberismo Bot',
    });
  });

  test('static generation skips the event stream', async () => {
    const response = await app.request(
      `${base}/events`,
      { headers: { cookie: 'mock-user=alice' } },
      { [SSG_CONTEXT]: true },
    );
    expect(response.status).toBe(404);
    expect(response.headers.get(X_HONO_DISABLE_SSG_HEADER_KEY)).toBe('true');
  });

  test('a renamed project keeps its subscriptions under the new prefix', async () => {
    // Needs a project it can rename without touching the shared one.
    const ownPath = await createTempTestData('decision-records');
    try {
      const own = await openTestWorkspace(ownPath);
      const ownApp = createApp(
        new MockAuthProvider({ roster: true }),
        directoryOf(own),
      );
      const { ready } = await connect('alice', ownApp);
      const renamed = await ownApp.request(`${base}/project`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: 'mock-user=alice',
        },
        body: JSON.stringify({ cardKeyPrefix: 'renamed' }),
      });
      expect(renamed.status).toBe(200);

      const response = await ownApp.request(
        '/api/projects/renamed/events/presence',
        {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            cookie: 'mock-user=alice',
          },
          body: JSON.stringify({
            connectionId: ready.connectionId,
            cardKey: null,
            sequence: 1,
            mode: 'viewing',
          }),
        },
      );
      expect(response.status).toBe(204);
    } finally {
      await cleanupTempTestData(ownPath);
    }
  });

  test('replacing the project closes its subscriptions', async () => {
    // Needs an app it can reset without touching the shared one.
    const ownPath = await createTempTestData('decision-records');
    const env = { ...process.env };
    process.env.NODE_ENV = 'test';
    process.env.npm_config_project_path = ownPath;
    process.env.CYBERISMO_GOLDEN_PATH = tempTestDataPath;
    try {
      const own = await openTestWorkspace(ownPath);
      const ownApp = createApp(
        new MockAuthProvider({ roster: true }),
        directoryOf(own),
      );
      const { stream } = await connect('alice', ownApp);
      const reset = await ownApp.request('/api/test/reset', {
        method: 'POST',
      });
      expect(reset.status).toBe(204);
      expect((await stream.reader.read()).done).toBe(true);
    } finally {
      process.env = env;
      await cleanupTempTestData(ownPath);
    }
  });
});

const fullCapabilities = {
  canSeeIdentity: true,
  canDeclareEditing: true,
  canSeePresence: true,
};
const readerCapabilities = {
  canSeeIdentity: false,
  canDeclareEditing: false,
  canSeePresence: false,
};

describe('presence bookkeeping', () => {
  function setup() {
    const events = new ProjectEvents();
    const messages: SSEMessage[] = [];
    const user = { id: 'same-user', name: 'Alice' };
    const connect = () =>
      events.connect(user, fullCapabilities, testDelivery(messages));
    const latest = (event: string) =>
      JSON.parse(
        String(
          messages.filter((message) => message.event === event).at(-1)!.data,
        ),
      );
    return { events, connect, latest, messages, user };
  }

  test('deduplicates tabs, prefers editing, and ignores delayed updates', () => {
    const { events, connect, latest, messages } = setup();
    try {
      const first = connect();
      const second = connect();
      events.update(first, 'same-user', 1, 'decision_5', 'viewing');
      events.update(second, 'same-user', 2, 'decision_5', 'editing');
      events.update(second, 'same-user', 1, null, 'viewing');
      expect(latest('presence.updated').users).toEqual([
        { userId: 'same-user', userName: 'Alice', mode: 'editing' },
      ]);

      events.disconnect(second);
      expect(latest('presence.updated').users).toEqual([
        { userId: 'same-user', userName: 'Alice', mode: 'viewing' },
      ]);
      const delivered = messages.length;
      events.disconnect(first);
      // Nobody is left subscribed to decision_5, so the vacancy reaches no one.
      expect(messages).toHaveLength(delivered);
      expect(
        events.update(first, 'same-user', 3, 'decision_5', 'editing'),
      ).toBe(false);
    } finally {
      events.dispose();
    }
  });

  test.each([
    [
      'an editor',
      fullCapabilities,
      { cardKey: 'decision_6', userId: 'admin', userName: 'Admin' },
    ],
    ['a reader', readerCapabilities, { cardKey: 'decision_6' }],
  ])(
    "%s on one card hears another card's updates but not its presence",
    (_, capabilities, expected) => {
      vi.useFakeTimers();
      const events = new ProjectEvents();
      const onDecision5: SSEMessage[] = [];
      const onDecision6: SSEMessage[] = [];
      const admin = { id: 'admin', name: 'Admin' };
      try {
        const five = events.connect(
          admin,
          capabilities,
          testDelivery(onDecision5),
        );
        const six = events.connect(
          admin,
          fullCapabilities,
          testDelivery(onDecision6),
        );
        events.update(five, admin.id, 1, 'decision_5', 'viewing');
        events.update(six, admin.id, 1, 'decision_6', 'viewing');
        onDecision5.length = 0;
        onDecision6.length = 0;

        vi.advanceTimersByTime(1_000);
        events.update(six, admin.id, 2, 'decision_6', 'editing');
        events.cardsUpdated(['decision_6'], { kind: 'user', ...admin });

        expect(
          onDecision5.map((m) => [m.event, JSON.parse(String(m.data))]),
        ).toEqual([['card.updated', expected]]);
        expect(onDecision6.map((m) => m.event)).toEqual([
          'presence.updated',
          'card.updated',
        ]);
      } finally {
        events.dispose();
      }
    },
  );

  test("a reader's editing declaration is stored and broadcast as viewing", () => {
    const events = new ProjectEvents();
    const editorMessages: SSEMessage[] = [];
    const readerMessages: SSEMessage[] = [];
    const editor = { id: 'mock-user-bob', name: 'Bob' };
    const reader = { id: 'mock-user-carol', name: 'Carol' };
    try {
      const editorConn = events.connect(
        editor,
        fullCapabilities,
        testDelivery(editorMessages),
      );
      const readerConn = events.connect(
        reader,
        readerCapabilities,
        testDelivery(readerMessages),
      );
      events.update(editorConn, editor.id, 1, 'decision_5', 'viewing');
      events.update(readerConn, reader.id, 1, 'decision_5', 'editing');

      const latest = JSON.parse(
        String(
          editorMessages.filter((m) => m.event === 'presence.updated').at(-1)!
            .data,
        ),
      );
      expect(latest.users).toEqual([
        { userId: 'mock-user-bob', userName: 'Bob', mode: 'viewing' },
        { userId: 'mock-user-carol', userName: 'Carol', mode: 'viewing' },
      ]);
      expect(
        readerMessages.filter((m) => m.event === 'presence.updated'),
      ).toEqual([]);
    } finally {
      events.dispose();
    }
  });

  test('new subscribers receive no presence, even with other cards occupied', () => {
    const { events, connect, latest } = setup();
    try {
      events.update(connect(), 'same-user', 1, 'decision_5', 'editing');
      connect();
      expect(latest('ready')).toEqual({ connectionId: expect.any(String) });
    } finally {
      events.dispose();
    }
  });

  test('a project has one set of events until it is dropped', async () => {
    // Each project's handle subscribes to its changes.
    const changes = { subscribe: () => () => {} };
    const directory = {
      open: async (prefix: string) => {
        if (prefix !== 'one' && prefix !== 'two') {
          throw new ProjectNotFoundError(prefix);
        }
        return { changes };
      },
    } as unknown as ProjectDirectory;
    const projects = new EventsByProject(directory);
    const [first, raced] = await Promise.all([
      projects.for('one'),
      projects.for('one'),
    ]);
    expect(raced).toBe(first);
    expect(await projects.for('one')).toBe(first);
    expect(await projects.for('two')).not.toBe(first);
    await expect(projects.for('three')).rejects.toThrow(ProjectNotFoundError);
    projects.drop('one');
    expect(await projects.for('one')).not.toBe(first);
    projects.drop('one');
    projects.drop('two');
  });

  test("a project's events follow its rename from its changes", async () => {
    // Needs a project it can rename without touching the shared one.
    const ownPath = await createTempTestData('decision-records');
    try {
      const directory = directoryOf(await openTestWorkspace(ownPath));
      const projects = new EventsByProject(directory);
      const first = await projects.for('decision');

      await directory.rename('decision', 'renamed', SYSTEM_ACTOR);

      expect(await projects.for('renamed')).toBe(first);
      await expect(projects.for('decision')).rejects.toThrow(
        ProjectNotFoundError,
      );
      projects.drop('renamed');
    } finally {
      await cleanupTempTestData(ownPath);
    }
  });

  test('presence expires unless renewed', () => {
    vi.useFakeTimers();
    const { events, connect, latest, messages } = setup();
    try {
      const connection = connect();
      events.update(connection, 'same-user', 1, 'decision_5', 'viewing');
      vi.advanceTimersByTime(60_000);
      events.update(connection, 'same-user', 2, 'decision_5', 'viewing');
      vi.advanceTimersByTime(60_000);
      expect(latest('presence.updated').users).toHaveLength(1);
      vi.advanceTimersByTime(30_000);
      const delivered = messages.length;
      // Sole subscriber, so expiry reaches no one; rejoin proves it lapsed.
      events.update(connection, 'same-user', 3, 'decision_5', 'viewing');
      expect(messages.length).toBeGreaterThan(delivered);
      expect(latest('presence.updated').users).toEqual([
        { userId: 'same-user', userName: 'Alice', mode: 'viewing' },
      ]);
    } finally {
      events.dispose();
    }
  });

  test('a card named twice by one write is notified once', () => {
    const { events, connect, messages, user } = setup();
    try {
      const connectionId = connect();
      events.update(connectionId, user.id, 1, 'decision_5', 'viewing');
      messages.length = 0;
      events.cardsUpdated(['decision_5', 'decision_6', 'decision_5'], {
        kind: 'user',
        ...user,
      });
      expect(
        messages.map((message) => JSON.parse(String(message.data)).cardKey),
      ).toEqual(['decision_5', 'decision_6']);
    } finally {
      events.dispose();
    }
  });

  test('a remaining subscriber observes every departure from the card', () => {
    vi.useFakeTimers();
    const events = new ProjectEvents();
    const aMessages: SSEMessage[] = [];
    const a = { id: 'a', name: 'A' };
    const b = { id: 'b', name: 'B' };
    const latestA = (event: string) =>
      JSON.parse(
        String(aMessages.filter((m) => m.event === event).at(-1)!.data),
      );
    try {
      const aConn = events.connect(
        a,
        fullCapabilities,
        testDelivery(aMessages),
      );
      const bConn = events.connect(b, fullCapabilities, testDelivery());
      events.update(aConn, a.id, 1, 'decision_5', 'viewing');
      events.update(bConn, b.id, 1, 'decision_5', 'viewing');

      vi.advanceTimersByTime(30_000);
      events.update(bConn, b.id, 2, 'decision_5', 'editing');
      expect(latestA('presence.updated').users).toEqual([
        { userId: 'a', userName: 'A', mode: 'viewing' },
        { userId: 'b', userName: 'B', mode: 'editing' },
      ]);

      vi.advanceTimersByTime(30_000);
      events.update(bConn, b.id, 3, null, 'viewing');
      expect(latestA('presence.updated').users).toEqual([
        { userId: 'a', userName: 'A', mode: 'viewing' },
      ]);

      vi.advanceTimersByTime(30_000);
      events.update(bConn, b.id, 4, 'decision_5', 'viewing');
      vi.advanceTimersByTime(60_000);
      events.update(aConn, a.id, 2, 'decision_5', 'viewing');
      vi.advanceTimersByTime(30_000);
      expect(latestA('presence.updated').users).toEqual([
        { userId: 'a', userName: 'A', mode: 'viewing' },
      ]);
    } finally {
      events.dispose();
    }
  });

  test('a renewal does not reset the movement clock, so a later real move is not needlessly deferred', () => {
    vi.useFakeTimers();
    const { events, connect, latest, messages } = setup();
    try {
      const connection = connect();
      events.update(connection, 'same-user', 1, 'decision_5', 'viewing');

      // A heartbeat-driven renewal at 900ms, unrelated to any real movement.
      vi.advanceTimersByTime(900);
      events.update(connection, 'same-user', 2, 'decision_5', 'viewing');

      // Only 200ms after the renewal, but past 1s since the original move.
      vi.advanceTimersByTime(200);
      messages.length = 0;
      events.update(connection, 'same-user', 3, 'decision_6', 'viewing');
      expect(latest('presence.updated').cardKey).toBe('decision_6');
    } finally {
      events.dispose();
    }
  });
});

describe('change events', () => {
  test('announce the cards their events name, as their actor and its agent, until disposed', () => {
    let listener: ((event: ChangeEvent) => void) | undefined;
    const events = new ProjectEvents({
      subscribe: (added) => {
        listener = added;
        return () => (listener = undefined);
      },
    });
    const messages: SSEMessage[] = [];
    const editor = { id: 'editor', name: 'Editor' };
    const connectionId = events.connect(
      editor,
      fullCapabilities,
      testDelivery(messages),
    );
    events.update(connectionId, editor.id, 1, 'decision_5', 'viewing');
    const toReader: SSEMessage[] = [];
    events.connect(
      { id: 'reader', name: 'Reader' },
      readerCapabilities,
      testDelivery(toReader),
    );

    listener!({
      project: 'decision',
      workspace: 'main',
      epoch: 'epoch',
      revision: 1,
      actor: {
        kind: 'connector',
        id: 'bot',
        name: 'Bot',
        agent: { name: 'claude' },
      },
      cause: 'direct',
      at: '2026-10-13T00:00:00.000Z',
      changes: [
        { kind: 'resource.changed', name: 'decision/cardTypes/decision' },
        { kind: 'card.removed', key: 'decision_5' },
      ],
    });
    events.dispose();

    expect(listener).toBeUndefined();
    expect(
      messages
        .filter((message) => message.event === 'card.updated')
        .map((message) => JSON.parse(String(message.data))),
    ).toEqual([
      {
        cardKey: 'decision_5',
        userId: 'bot',
        userName: 'Bot',
        agentName: 'claude',
      },
    ]);
    // Who wrote it, the agent too, is an identity.
    expect(
      toReader
        .filter((message) => message.event === 'card.updated')
        .map((message) => JSON.parse(String(message.data))),
    ).toEqual([{ cardKey: 'decision_5' }]);
  });

  test('announce that the project may have moved on', () => {
    let listener: ((event: ChangeEvent) => void) | undefined;
    const events = new ProjectEvents({
      subscribe: (added) => {
        listener = added;
        return () => (listener = undefined);
      },
    });
    const messages: SSEMessage[] = [];
    events.connect(
      { id: 'reader', name: 'Reader' },
      readerCapabilities,
      testDelivery(messages),
    );
    const write = (over: Partial<ChangeEvent>): ChangeEvent => ({
      project: 'decision',
      workspace: 'main',
      epoch: 'epoch',
      revision: 1,
      actor: { kind: 'user', id: 'ann', name: 'Ann' },
      cause: 'direct',
      at: '2026-12-05T00:00:00.000Z',
      changes: [{ kind: 'settings.changed' }],
      ...over,
    });

    listener!(write({ commit: 'c1' }));
    // Not committed: the project moved on all the same, since an update or
    // a merge of a changeset commits it first
    listener!(write({}));
    // A changeset's commit moves the changeset, not the project
    listener!(write({ commit: 'c2', workspace: { changeSet: 'abcd1234' } }));
    listener!(
      write({ cause: 'failed-write', changes: [{ kind: 'project.reloaded' }] }),
    );
    events.dispose();

    expect(
      messages
        .filter((message) => message.event === 'project.updated')
        .map((message) => JSON.parse(String(message.data))),
    ).toEqual([{ commit: 'c1' }, {}, {}]);
  });
});

describe('changeset events', () => {
  const event = (
    action: ChangeSetLifecycleEvent['action'],
    id = 'abcd1234',
  ): ChangeSetLifecycleEvent => ({
    project: 'decision',
    id,
    action,
    actor: { kind: 'user', id: 'bob', name: 'Bob' },
    at: '2026-12-04T00:00:00.000Z',
  });
  const told = (messages: SSEMessage[]) =>
    messages
      .filter((message) => message.event === 'changeset.updated')
      .map((message) => JSON.parse(String(message.data)));

  test('tell who changed a changeset only to those who may see identities', () => {
    const events = new ProjectEvents();
    const editor: SSEMessage[] = [];
    const reader: SSEMessage[] = [];
    events.connect(
      { id: 'e', name: 'E' },
      fullCapabilities,
      testDelivery(editor),
    );
    events.connect(
      { id: 'r', name: 'R' },
      readerCapabilities,
      testDelivery(reader),
    );
    const progress = { step: 1, steps: 3 };
    events.changeSetUpdated({ ...event('updating'), progress });
    events.dispose();

    const change = {
      id: 'abcd1234',
      action: 'updating',
      at: '2026-12-04T00:00:00.000Z',
      progress,
    };
    expect(told(editor)).toEqual([
      { ...change, userId: 'bob', userName: 'Bob' },
    ]);
    expect(told(reader)).toEqual([change]);
  });

  test('a closed changeset ends its connections with its close', () => {
    const events = new ProjectEvents();
    const delivery = { send: vi.fn(), close: vi.fn(), terminate: vi.fn() };
    events.connect({ id: 'e', name: 'E' }, fullCapabilities, delivery);
    delivery.send.mockClear();
    events.changeSetClosed(event('closed'));

    // Ended with the message, not told it and left open, nor closed first
    expect(delivery.terminate).toHaveBeenCalledOnce();
    expect(
      told(delivery.terminate.mock.calls.map(([message]) => message)),
    ).toEqual([
      {
        id: 'abcd1234',
        action: 'closed',
        at: '2026-12-04T00:00:00.000Z',
        userId: 'bob',
        userName: 'Bob',
      },
    ]);
    expect(delivery.send).not.toHaveBeenCalled();
    expect(delivery.close).not.toHaveBeenCalled();
    // A client that connects to the dropped events is closed at once
    const late = vi.fn();
    events.connect({ id: 'e', name: 'E' }, fullCapabilities, {
      ...testDelivery(),
      close: late,
    });
    expect(late).toHaveBeenCalledOnce();
  });

  test("follow a project's changesets from its first use, and drop a changeset's events as it closes", async () => {
    const changes = { subscribe: () => () => {} };
    let lifecycle: ((event: ChangeSetLifecycleEvent) => void) | undefined;
    const unsubscribe = vi.fn();
    const changeSets = vi.fn<() => Promise<unknown>>(async () => ({
      subscribe: (listener: (event: ChangeSetLifecycleEvent) => void) => {
        lifecycle = listener;
        return unsubscribe;
      },
    }));
    // Not yet a project that can have changesets
    changeSets.mockResolvedValueOnce(undefined);
    changeSets.mockResolvedValueOnce(undefined);
    changeSets.mockResolvedValueOnce(undefined);
    const opened: unknown[] = [];
    const directory = {
      open: async (
        _prefix: string,
        _actor: unknown,
        _identity: unknown,
        options?: { target?: string },
      ) => {
        opened.push(options?.target ?? 'main');
        return { changes };
      },
      changeSets,
    } as unknown as ProjectDirectory;
    const projects = new EventsByProject(directory);

    const project = await projects.for('decision');
    // Followed from the first use of the project, and asked again later
    expect(changeSets).toHaveBeenCalledOnce();
    await projects.followChangeSets('decision');
    expect(changeSets).toHaveBeenCalledTimes(2);
    await expect(
      projects.forChangeSet('decision', 'abcd1234'),
    ).rejects.toBeInstanceOf(ChangeSetsUnavailableError);
    // Tried again once it can
    await projects.followChangeSets('decision');
    await projects.followChangeSets('decision');
    expect(changeSets).toHaveBeenCalledTimes(4);

    const first = await projects.forChangeSet('decision', 'abcd1234');
    expect(await projects.forChangeSet('decision', 'abcd1234')).toBe(first);
    expect(changeSets).toHaveBeenCalledTimes(4);
    expect(opened).toEqual(['main', 'abcd1234']);
    const onProject: SSEMessage[] = [];
    const onChangeSet: SSEMessage[] = [];
    project.connect(
      { id: 'e', name: 'E' },
      fullCapabilities,
      testDelivery(onProject),
    );
    first.connect(
      { id: 'e', name: 'E' },
      fullCapabilities,
      testDelivery(onChangeSet),
    );

    lifecycle!(event('reviewed'));
    lifecycle!(event('started', 'other123'));
    lifecycle!(event('closed'));
    await vi.waitFor(() =>
      expect(told(onChangeSet).map(({ action }) => action)).toEqual([
        'reviewed',
        'closed',
      ]),
    );
    expect(told(onProject).map(({ action }) => action)).toEqual([
      'reviewed',
      'started',
      'closed',
    ]);
    const next = await projects.forChangeSet('decision', 'abcd1234');
    expect(next).not.toBe(first);

    projects.drop('decision');
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  });
});

describe('stream rotation', () => {
  test('the stream closes at its computed lifetime, sending `rotating` last', async () => {
    // Its own checkout, so its events do not follow the shared one's writes.
    const own = await openTestWorkspace(tempTestDataPath);
    vi.useFakeTimers();
    // Whole-second-aligned so exp (epoch seconds) round-trips exactly, and
    // 75s life keeps the ~45s rotation clear of the 30s heartbeat ticks.
    const now = Math.floor(Date.now() / 1000) * 1000;
    const provider: AuthProvider = {
      authenticate: async () => ({
        id: 'exp-user',
        email: 'exp-user@example.com',
        name: 'Exp User',
        role: UserRole.Reader,
        exp: now / 1000 + 75,
      }),
    };
    const { stream } = await connect(
      'irrelevant',
      createApp(provider, directoryOf(own)),
    );
    vi.advanceTimersByTime(50_000);
    const names = await drainEventNames(stream.reader);
    expect(names.at(-1)).toBe('rotating');
  });

  test('jitter never pushes the lifetime past exp minus the margin', () => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(1);
    try {
      const now = Date.now();
      const exp = Math.floor(now / 1000) + 60;
      const margin = exp * 1000 - now - 30_000;
      expect(computeLifetimeMs(exp, now)).toBe(margin);
    } finally {
      spy.mockRestore();
    }
  });

  test('a token inside (or past) the rotation margin rotates at its own expiry, never negative', () => {
    const now = Math.floor(Date.now() / 1000) * 1000;
    expect(computeLifetimeMs(now / 1000 + 10, now)).toBe(10_000);
    expect(computeLifetimeMs(now / 1000 - 5, now)).toBe(0);
  });

  function setup() {
    const events = new ProjectEvents();
    const observed: SSEMessage[] = [];
    const observer = { id: 'observer', name: 'Observer' };
    const rotating = { id: 'rotating', name: 'Rotating' };
    const observerConn = events.connect(
      observer,
      fullCapabilities,
      testDelivery(observed),
    );
    return { events, observed, observer, rotating, observerConn };
  }

  test('a retiring connection keeps its presence: the observer sees no update, and the reconnecting connection is told the current list', () => {
    const { events, observed, observer, rotating, observerConn } = setup();
    try {
      const oldConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(),
      );
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.update(oldConn, rotating.id, 1, 'decision_5', 'viewing');
      observed.length = 0;

      events.retire(oldConn);
      const newMessages: SSEMessage[] = [];
      const newConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(newMessages),
      );
      events.update(newConn, rotating.id, 1, 'decision_5', 'viewing');

      expect(observed).toEqual([]);
      const presenceMessages = newMessages.filter(
        (m) => m.event === 'presence.updated',
      );
      expect(presenceMessages).toHaveLength(1);
      expect(JSON.parse(String(presenceMessages[0].data)).users).toEqual([
        { userId: 'observer', userName: 'Observer', mode: 'viewing' },
        { userId: 'rotating', userName: 'Rotating', mode: 'viewing' },
      ]);
    } finally {
      events.dispose();
    }
  });

  test('a retired editing entry stops masking the live viewing one well before its lease would have run', () => {
    vi.useFakeTimers();
    const { events, observed, observer, rotating, observerConn } = setup();
    try {
      const oldConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(),
      );
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.update(oldConn, rotating.id, 1, 'decision_5', 'editing');

      // Rotation: the old connection retires, the replacement comes back and
      // the user is no longer editing.
      events.retire(oldConn);
      const newConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(),
      );
      events.update(newConn, rotating.id, 1, 'decision_5', 'viewing');
      observed.length = 0;

      // The retired entry still carries mode 'editing', and editing wins in
      // users(), so it masks the live entry until its lease lapses. That must
      // be the reconnect gap, not the remainder of a 90-second lease.
      vi.advanceTimersByTime(45_000);
      const latest = observed
        .filter((m) => m.event === 'presence.updated')
        .at(-1);
      expect(latest).toBeDefined();
      expect(JSON.parse(String(latest!.data)).users).toEqual([
        { userId: 'observer', userName: 'Observer', mode: 'viewing' },
        { userId: 'rotating', userName: 'Rotating', mode: 'viewing' },
      ]);
    } finally {
      events.dispose();
      vi.useRealTimers();
    }
  });

  test("users() sorting keeps the serialization stable when expire() later deletes the connection that anchored a user's array position", () => {
    vi.useFakeTimers();
    const events = new ProjectEvents();
    const observed: SSEMessage[] = [];
    const observer = { id: 'observer', name: 'Observer' };
    const rotating = { id: 'rotating', name: 'Rotating' };
    try {
      // rotating's connection is created first, so it alone determines
      // where 'rotating' lands in the unsorted dedup order below.
      const oldConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(),
      );
      const observerConn = events.connect(
        observer,
        fullCapabilities,
        testDelivery(observed),
      );
      events.update(oldConn, rotating.id, 1, 'decision_5', 'viewing');
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');

      events.retire(oldConn);
      const newConn = events.connect(
        rotating,
        fullCapabilities,
        testDelivery(),
      );
      events.update(newConn, rotating.id, 1, 'decision_5', 'viewing');
      observed.length = 0;

      vi.advanceTimersByTime(60_000);
      // Renew the two live connections; the retired one never renews, so
      // only its 90s lease lapses and expire() deletes it.
      events.update(observerConn, observer.id, 2, 'decision_5', 'viewing');
      events.update(newConn, rotating.id, 2, 'decision_5', 'viewing');
      vi.advanceTimersByTime(30_000);

      expect(observed).toEqual([]);
    } finally {
      events.dispose();
    }
  });

  test('switching cards is delivered even when the new card happens to serialize identically to the old one', () => {
    vi.useFakeTimers();
    const events = new ProjectEvents();
    const c = { id: 'c', name: 'C' };
    const other = { id: 'other', name: 'Other' };
    const messages: SSEMessage[] = [];
    try {
      const cConn = events.connect(c, fullCapabilities, testDelivery(messages));
      const otherOnFive = events.connect(
        other,
        fullCapabilities,
        testDelivery(),
      );
      const otherOnSix = events.connect(
        other,
        fullCapabilities,
        testDelivery(),
      );
      events.update(otherOnFive, other.id, 1, 'decision_5', 'viewing');
      events.update(otherOnSix, other.id, 1, 'decision_6', 'viewing');
      events.update(cConn, c.id, 1, 'decision_5', 'viewing');
      messages.length = 0;

      // Both cards now hold identical occupancy ([c, other] viewing), so a
      // naive card-agnostic dedup would wrongly suppress this delivery.
      vi.advanceTimersByTime(1_000);
      events.update(cConn, c.id, 2, 'decision_6', 'viewing');
      const onSix = messages.some(
        (m) =>
          m.event === 'presence.updated' &&
          JSON.parse(String(m.data)).cardKey === 'decision_6',
      );
      expect(onSix).toBe(true);
    } finally {
      events.dispose();
    }
  });

  test('update() rejects a retired connection, even mid-lease', () => {
    const { events, observer, observerConn } = setup();
    try {
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.retire(observerConn);
      expect(
        events.update(observerConn, observer.id, 2, 'decision_5', 'viewing'),
      ).toBe(false);
    } finally {
      events.dispose();
    }
  });

  test('expire() deletes retired connections instead of leaking them', () => {
    vi.useFakeTimers();
    const { events, observer, observerConn } = setup();
    try {
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.retire(observerConn);
      vi.advanceTimersByTime(120_000);
      expect(
        events.update(observerConn, observer.id, 2, 'decision_5', 'viewing'),
      ).toBe(false);
    } finally {
      events.dispose();
    }
  });
});

describe('card update notifications', () => {
  const asBob = { cookie: 'mock-user=bob' };
  const json = (body: unknown) => ({
    headers: { 'content-type': 'application/json', ...asBob },
    body: JSON.stringify(body),
  });
  const link = { toCard: 'decision_6', linkType: 'decision/linkTypes/test' };
  const attach = async (filename: string) => {
    const form = new FormData();
    form.append('files', new Blob(['hello'], { type: 'text/plain' }), filename);
    return app.request(`${base}/cards/decision_5/attachments`, {
      method: 'POST',
      headers: asBob,
      body: form,
    });
  };
  const addLink = async (description: string) =>
    app.request(`${base}/cards/decision_5/links`, {
      method: 'POST',
      ...json({ ...link, direction: 'outbound', description }),
    });

  let notify: MockInstance<ProjectEvents['cardsUpdated']>;
  let retargeted: string;
  let edited: string;

  beforeAll(async () => {
    const [target] = await ws.cards.create(
      'decision/templates/decision',
      'decision_5',
    );
    retargeted = target.key;
    const [scratch] = await ws.cards.create(
      'decision/templates/decision',
      'decision_5',
    );
    edited = scratch.key;
  });
  beforeEach(() => {
    // Only the shared app's events follow this checkout.
    notify = vi.spyOn(ProjectEvents.prototype, 'cardsUpdated');
  });
  afterEach(() => notify.mockRestore());

  const bodies: {
    field: string;
    body: () => unknown;
    notifies: number;
    prepare?: () => Promise<unknown>;
  }[] = [
    { field: 'nothing', body: () => ({}), notifies: 0 },
    { field: 'state', body: () => ({ state: 'Approve' }), notifies: 1 },
    { field: 'content', body: () => ({ content: 'Edited body' }), notifies: 1 },
    {
      field: 'metadata',
      body: () => ({ metadata: { title: 'Edited title' } }),
      notifies: 1,
    },
    { field: 'parent', body: () => ({ parent: 'decision_6' }), notifies: 1 },
    {
      field: 'index',
      body: () => ({ index: 0 }),
      notifies: 1,
      // A sibling ranked first, so that index 0 is a move: a write that
      // changes nothing notifies no one.
      prepare: async () => {
        const [sibling] = await ws.cards.create(
          'decision/templates/decision',
          'decision_6',
        );
        await ws.cards.rankFirst(sibling.key);
      },
    },
  ];

  test.each(bodies)(
    'a PATCH body carrying $field notifies $notifies time(s)',
    async ({ body, notifies, prepare }) => {
      await prepare?.();
      notify.mockClear();
      expect((await patch(edited, body())).status).toBe(200);
      expect(notify.mock.calls).toEqual(
        notifies
          ? [
              [
                // Re-ranking also names the siblings it re-ranked.
                expect.arrayContaining([edited]),
                expect.objectContaining({ id: 'mock-user-bob' }),
              ],
            ]
          : [],
      );
    },
  );

  const writes: {
    route: string;
    prepare: () => Promise<unknown>;
    write: () => Promise<Response>;
    keys: () => string[];
  }[] = [
    {
      route: 'attachment upload',
      prepare: async () => {},
      write: () => attach('added.txt'),
      keys: () => ['decision_5'],
    },
    {
      route: 'attachment removal',
      prepare: () => attach('removed.txt'),
      write: async () =>
        app.request(`${base}/cards/decision_5/attachments/removed.txt`, {
          method: 'DELETE',
          headers: asBob,
        }),
      keys: () => ['decision_5'],
    },
    {
      route: 'link creation',
      prepare: async () => {},
      write: () => addLink('created'),
      keys: () => ['decision_5', 'decision_6'],
    },
    {
      route: 'link removal',
      prepare: () => addLink('removed'),
      write: async () =>
        app.request(`${base}/cards/decision_5/links`, {
          method: 'DELETE',
          ...json({ ...link, direction: 'outbound', description: 'removed' }),
        }),
      keys: () => ['decision_5', 'decision_6'],
    },
    {
      route: 'link update',
      prepare: () => addLink('before'),
      write: async () =>
        app.request(`${base}/cards/decision_5/links`, {
          method: 'PUT',
          ...json({
            ...link,
            toCard: retargeted,
            direction: 'outbound',
            description: 'after',
            previousToCard: link.toCard,
            previousLinkType: link.linkType,
            previousDirection: 'outbound',
            previousDescription: 'before',
          }),
        }),
      keys: () => ['decision_5', retargeted, 'decision_6'],
    },
  ];

  test.each(writes)(
    '$route notifies the cards it wrote',
    async ({ prepare, write, keys }) => {
      await prepare();
      notify.mockClear();
      expect((await write()).status).toBe(200);
      expect(notify.mock.calls.map(([notified]) => notified)).toEqual([keys()]);
    },
  );
});
