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
  PERMIT_ALL,
  PERMIT_READ,
  ProjectNotFoundError,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import { X_HONO_DISABLE_SSG_HEADER_KEY } from 'hono/ssg';
import type { SSEMessage } from 'hono/streaming';
import type { ChangeEvent } from '@cyberismo/model';
import { createApp } from '../src/app.js';
import type { AuthProvider } from '../src/auth/types.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import { computeLifetimeMs } from '../src/routes/events/lifetime.js';
import { ProjectEvents } from '../src/routes/events/project-events.js';
import type { Delivery } from '../src/routes/events/project-events.js';
import { EventsByProject } from '../src/routes/events/events-by-project.js';
import { UserRole } from '../src/types.js';
import { defaultPolicy, type AccessPolicy } from '../src/auth/policy.js';
import { setPolicy } from '../src/overlay.js';
import { createTempTestData, cleanupTempTestData } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

let app: ReturnType<typeof createApp>;
let tempTestDataPath: string;
let ws: Workspace;
let registry: ProjectDirectory;
// Not exported by hono; the env key toSSG sets on the requests it makes.
const SSG_CONTEXT = 'HONO_SSG_CONTEXT';
const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
const base = '/api/workspaces/decision';

beforeAll(async () => {
  process.argv = [];
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
  registry = directoryOf(ws);
  app = createApp(new MockAuthProvider({ roster: true }), registry);
});
afterEach(async () => {
  await Promise.all(readers.splice(0).map((reader) => reader.cancel()));
  vi.useRealTimers();
});
afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

async function nextEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  name: string,
  timeoutMs = 2000,
) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Missing ${name}`)), timeoutMs);
  });
  try {
    return await Promise.race([
      timeout,
      (async () => {
        const decoder = new TextDecoder();
        let text = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error('Stream closed');
          text += decoder.decode(value, { stream: true });
          const blocks = text.split('\n\n');
          text = blocks.pop()!;
          for (const block of blocks) {
            if (!block.includes(`event: ${name}\n`)) continue;
            const data = block
              .split('\n')
              .find((line) => line.startsWith('data: '))!;
            return JSON.parse(data.slice(6));
          }
        }
      })(),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

/** A short window is enough: delivery is synchronous with the write. */
async function noEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  name: string,
) {
  await expect(nextEvent(reader, name, 300)).rejects.toThrow(`Missing ${name}`);
}

/** The next `count` events but heartbeats, with their data parsed. */
async function nextEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  count: number,
) {
  const decoder = new TextDecoder();
  let text = '';
  const events: { event: string; data: unknown }[] = [];
  while (events.length < count) {
    const { value, done } = await reader.read();
    if (done) throw new Error('Stream closed');
    text += decoder.decode(value, { stream: true });
    const blocks = text.split('\n\n');
    text = blocks.pop()!;
    for (const block of blocks) {
      const event = block.match(/^event: (.+)$/m)?.[1];
      if (!event || event === 'hb') continue;
      const data = block.match(/^data: (.*)$/m)?.[1] ?? '';
      events.push({ event, data: JSON.parse(data) });
    }
  }
  return events;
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
  const reader = response.body!.getReader();
  readers.push(reader);
  return { reader, ready: await nextEvent(reader, 'ready') };
}

async function presence(
  connectionId: string,
  cardKey: string | null,
  sequence = 1,
  user = 'alice',
  mode = 'viewing',
  target = app,
) {
  return target.request(`${base}/events/presence`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      cookie: `mock-user=${user}`,
    },
    body: JSON.stringify({ connectionId, cardKey, sequence, mode }),
  });
}

const cardRoutes = {
  content: 'PUT',
  fields: 'PATCH',
  transition: 'POST',
  move: 'POST',
} as const;

// Writes to a card through one of its write routes.
async function writeCard(
  cardKey: string,
  route: keyof typeof cardRoutes,
  body: unknown,
  user = 'bob',
) {
  return app.request(`${base}/cards/${cardKey}/${route}`, {
    method: cardRoutes[route],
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
    const { reader: carolStream, ready: carolReady } = await connect('carol');
    const { reader: bobStream, ready: bobReady } = await connect('bob');
    expect(carolReady).toEqual({
      connectionId: expect.any(String),
      actions: ['project.read'],
    });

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
    const { reader } = await connect();
    vi.advanceTimersByTime(30_000);
    expect(decode(await reader.read())).toBe('event: hb\ndata: \n\n');
  });

  test('connection IDs are bound to their user and invalid cards are rejected', async () => {
    const { ready } = await connect();
    expect(
      (await presence(ready.connectionId, 'decision_5', 1, 'bob')).status,
    ).toBe(404);
    expect((await presence(ready.connectionId, 'missing')).status).toBe(404);
  });

  test('card.updated withholds identity below Editor', async () => {
    const { reader: carolStream, ready: carolReady } = await connect('carol');
    const { reader: bobStream, ready: bobReady } = await connect('bob');
    expect(
      (await presence(carolReady.connectionId, 'decision_5', 1, 'carol'))
        .status,
    ).toBe(204);
    expect(
      (await presence(bobReady.connectionId, 'decision_5', 1, 'bob')).status,
    ).toBe(204);

    const written = { content: 'Written content' };
    expect(
      (await writeCard('decision_5', 'content', written, 'alice')).status,
    ).toBe(204);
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
    const { reader, ready } = await connect('bob');
    await presence(ready.connectionId, 'decision_6', 1, 'bob');

    // The test's handle acts as the system.
    await ws.cards.edit('decision_6', 'Written without a route');
    expect(await nextEvent(reader, 'card.updated')).toEqual({
      cardKey: 'decision_6',
      userId: 'cyberismo',
      userName: 'Cyberismo Bot',
    });
  });

  test('ready tells the user what they may do in the project', async () => {
    expect((await connect('carol')).ready.actions).toEqual(['project.read']);
    expect((await connect('bob')).ready.actions).toEqual([
      'project.read',
      'cards.write',
    ]);
    expect((await connect('alice')).ready.actions).toEqual([
      'project.read',
      'cards.write',
      'configuration.write',
    ]);
  });

  test('the heartbeat reconnects a stream whose actions changed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    // An administrator keeps every action under a freeze.
    const { reader: admin } = await connect('alice');
    const { reader: editor } = await connect('bob');
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    try {
      vi.advanceTimersByTime(30_000);
      expect(await drainEventNames(editor)).toEqual(['rotating']);
      expect(decode(await admin.read())).toBe('event: hb\ndata: \n\n');
      // The next connection opens with the actions left.
      const { reader: frozen, ready } = await connect('bob');
      expect(ready.actions).toEqual(['project.read']);
      vi.advanceTimersByTime(30_000);
      expect(decode(await frozen.read())).toBe('event: hb\ndata: \n\n');
      setPolicy({ readOnly: false, projects: {} });
      vi.advanceTimersByTime(30_000);
      expect(await drainEventNames(frozen)).toEqual(['rotating']);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  test('after a freeze, others see the reconnected editor as viewing', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    const { reader: admin, ready: adminReady } = await connect('alice');
    const { reader: editor, ready: editorReady } = await connect('bob');
    await presence(adminReady.connectionId, 'decision_6');
    await nextEvent(admin, 'presence.updated');
    await presence(editorReady.connectionId, 'decision_6', 1, 'bob', 'editing');
    expect((await nextEvent(admin, 'presence.updated')).users).toEqual([
      { userId: 'mock-user-alice', userName: 'Alice', mode: 'viewing' },
      { userId: 'mock-user-bob', userName: 'Bob', mode: 'editing' },
    ]);
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    try {
      vi.advanceTimersByTime(30_000);
      expect((await drainEventNames(editor)).at(-1)).toBe('rotating');
      // The client declares its card again on the new connection. The old
      // one is retired, not dropped, so Bob never leaves the card.
      const { ready } = await connect('bob');
      await presence(ready.connectionId, 'decision_6', 1, 'bob', 'editing');
      expect((await nextEvent(admin, 'presence.updated')).users).toEqual([
        { userId: 'mock-user-alice', userName: 'Alice', mode: 'viewing' },
        { userId: 'mock-user-bob', userName: 'Bob', mode: 'viewing' },
      ]);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  test('a freeze takes identities, presence and editing from an open stream', async () => {
    const { reader: aliceStream, ready: aliceReady } = await connect('alice');
    const { reader: bobStream, ready: bobReady } = await connect('bob');
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    try {
      expect(
        (
          await presence(
            bobReady.connectionId,
            'decision_6',
            1,
            'bob',
            'editing',
          )
        ).status,
      ).toBe(204);
      expect(
        (await presence(aliceReady.connectionId, 'decision_6', 1, 'alice'))
          .status,
      ).toBe(204);
      // An administrator still sees Bob, but not as editing.
      expect(await nextEvent(aliceStream, 'presence.updated')).toEqual({
        cardKey: 'decision_6',
        users: [
          { userId: 'mock-user-alice', userName: 'Alice', mode: 'viewing' },
          { userId: 'mock-user-bob', userName: 'Bob', mode: 'viewing' },
        ],
      });

      const written = { content: 'Written while frozen' };
      expect(
        (await writeCard('decision_6', 'content', written, 'alice')).status,
      ).toBe(204);
      // Bob is told of the write, without who made it, and of no presence.
      expect(await nextEvents(bobStream, 1)).toEqual([
        { event: 'card.updated', data: { cardKey: 'decision_6' } },
      ]);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  test.each([
    [
      'its next event',
      async (own: Workspace) =>
        void (await own.cards.edit('decision_6', 'Not delivered')),
    ],
    ['its heartbeat', async () => void vi.advanceTimersByTime(30_000)],
  ])(
    'a stream whose user may no longer read the project ends at %s',
    async (_, next) => {
      vi.useFakeTimers({ toFake: ['setInterval'] });
      // Its own project, so that its events stay out of the shared app's.
      const ownPath = await createTempTestData('decision-records');
      const own = await openTestWorkspace(ownPath);
      let revoked = false;
      const policy: AccessPolicy = {
        project: (user, prefix) => {
          const permits = defaultPolicy.project(user, prefix);
          return (request) => !revoked && permits(request);
        },
        directory: defaultPolicy.directory,
      };
      const revocable = createApp(
        new MockAuthProvider({ roster: true }),
        directoryOf(own),
        undefined,
        undefined,
        undefined,
        policy,
      );
      try {
        const { reader } = await connect('bob', revocable);
        revoked = true;
        await next(own);
        expect(await drainEventNames(reader)).toEqual([]);
      } finally {
        await cleanupTempTestData(ownPath);
      }
    },
  );

  test('each card lets collaborate those who may change it', async () => {
    // Its own project, so that its events stay out of the shared app's.
    const ownPath = await createTempTestData('decision-records');
    const own = await openTestWorkspace(ownPath);
    // Alice may change only the configuration, Bob only project cards, and
    // Carol may only read.
    const split: AccessPolicy = {
      project: (user) => (request) =>
        request.action === 'project.read' ||
        (request.action === 'configuration.write' &&
          user.id === 'mock-user-alice') ||
        (request.action === 'cards.write' && user.id === 'mock-user-bob'),
      directory: () => () => false,
    };
    const ownApp = createApp(
      new MockAuthProvider({ roster: true }),
      directoryOf(own),
      undefined,
      undefined,
      undefined,
      split,
    );
    const declare = (
      { ready }: { ready: { connectionId: string } },
      user: string,
      cardKey: string,
      sequence: number,
    ) =>
      presence(ready.connectionId, cardKey, sequence, user, 'editing', ownApp);
    const viewing = (name: string) => ({
      userId: `mock-user-${name.toLowerCase()}`,
      userName: name,
      mode: 'viewing',
    });
    const editing = (name: string) => ({ ...viewing(name), mode: 'editing' });
    try {
      const alice = await connect('alice', ownApp);
      const bob = await connect('bob', ownApp);
      const carol = await connect('carol', ownApp);
      // Template card decision_1: Alice's to change, and hers alone to see.
      await declare(carol, 'carol', 'decision_1', 1);
      await declare(bob, 'bob', 'decision_1', 1);
      await declare(alice, 'alice', 'decision_1', 1);
      // Project card decision_5: Bob's.
      await declare(carol, 'carol', 'decision_5', 2);
      await declare(alice, 'alice', 'decision_5', 2);
      await declare(bob, 'bob', 'decision_5', 2);
      await own.cards.edit('decision_5', 'Written');
      await own.templateCards.edit('decision_1', 'Written');

      const written = (cardKey: string, identity: boolean) => ({
        event: 'card.updated',
        data: identity
          ? { cardKey, userId: 'cyberismo', userName: 'Cyberismo Bot' }
          : { cardKey },
      });
      const present = (cardKey: string, users: object[]) => ({
        event: 'presence.updated',
        data: { cardKey, users },
      });
      expect(await nextEvents(alice.reader, 4)).toEqual([
        present('decision_1', [
          editing('Alice'),
          viewing('Bob'),
          viewing('Carol'),
        ]),
        // Carol left; on decision_5 Alice is told nothing.
        present('decision_1', [editing('Alice'), viewing('Bob')]),
        written('decision_5', false),
        written('decision_1', true),
      ]);
      expect(await nextEvents(bob.reader, 3)).toEqual([
        present('decision_5', [
          viewing('Alice'),
          editing('Bob'),
          viewing('Carol'),
        ]),
        written('decision_5', true),
        written('decision_1', false),
      ]);
      expect(await nextEvents(carol.reader, 2)).toEqual([
        written('decision_5', false),
        written('decision_1', false),
      ]);
    } finally {
      await cleanupTempTestData(ownPath);
    }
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
      const renamed = await ownApp.request(`${base}/project/prefix`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          cookie: 'mock-user=alice',
        },
        body: JSON.stringify({ cardKeyPrefix: 'renamed' }),
      });
      expect(renamed.status).toBe(200);

      const response = await ownApp.request(
        '/api/workspaces/renamed/events/presence',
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
      const { reader } = await connect('alice', ownApp);
      const reset = await ownApp.request('/api/test/reset', {
        method: 'POST',
      });
      expect(reset.status).toBe(204);
      expect((await reader.read()).done).toBe(true);
    } finally {
      process.env = env;
      await cleanupTempTestData(ownPath);
    }
  });
});

const editorPermits = PERMIT_ALL;
const readerPermits = PERMIT_READ;

describe('presence bookkeeping', () => {
  function setup() {
    const events = new ProjectEvents();
    const messages: SSEMessage[] = [];
    const user = { id: 'same-user', name: 'Alice' };
    const connect = () =>
      events.connect(user, editorPermits, testDelivery(messages)).connectionId;
    const latest = (event: string) =>
      JSON.parse(
        String(
          messages.filter((message) => message.event === event).at(-1)!.data,
        ),
      );
    return { events, connect, latest, messages, user };
  }

  test.each([
    ['cards.write', 'configuration.write'],
    ['configuration.write', 'cards.write'],
  ])(
    'a card the project never held needs both write actions: %s alone is not enough',
    (_, missing) => {
      // Such as a removed card the stream never saw, or any while the cards
      // first load.
      const events = new ProjectEvents(undefined, () => undefined);
      const toAdmin: SSEMessage[] = [];
      const toHalf: SSEMessage[] = [];
      try {
        const admin = events.connect(
          { id: 'admin', name: 'Admin' },
          PERMIT_ALL,
          testDelivery(toAdmin),
        ).connectionId;
        const half = events.connect(
          { id: 'half', name: 'Half' },
          (request) => request.action !== missing,
          testDelivery(toHalf),
        ).connectionId;
        events.update(admin, 'admin', 1, 'gone_1', 'editing');
        events.update(half, 'half', 1, 'gone_1', 'editing');
        expect(JSON.parse(String(toAdmin.at(-1)!.data))).toEqual({
          cardKey: 'gone_1',
          users: [
            { userId: 'admin', userName: 'Admin', mode: 'editing' },
            { userId: 'half', userName: 'Half', mode: 'viewing' },
          ],
        });
        expect(toHalf.map((message) => message.event)).toEqual(['ready']);
      } finally {
        events.dispose();
      }
    },
  );

  test('a removed card is announced by its kind as last seen', () => {
    let listener: ((event: ChangeEvent) => void) | undefined;
    // The project holds decision_5 until the removal releases it.
    let held = true;
    const events = new ProjectEvents(
      {
        subscribe: (added) => {
          listener = added;
          return () => (listener = undefined);
        },
      },
      (cardKey) => (held && cardKey === 'decision_5' ? 'project' : undefined),
    );
    const toEditor: SSEMessage[] = [];
    const toConfigurer: SSEMessage[] = [];
    try {
      const editor = events.connect(
        { id: 'editor', name: 'Editor' },
        (request) => request.action !== 'configuration.write',
        testDelivery(toEditor),
      ).connectionId;
      events.connect(
        { id: 'configurer', name: 'Configurer' },
        (request) => request.action !== 'cards.write',
        testDelivery(toConfigurer),
      );
      events.update(editor, 'editor', 1, 'decision_5', 'editing');
      held = false;
      const removed = (revision: number): ChangeEvent => ({
        project: 'decision',
        workspace: 'main',
        epoch: 'epoch',
        revision,
        actor: { kind: 'user', id: 'bob', name: 'Bob' },
        cause: 'direct',
        at: '2026-10-13T00:00:00.000Z',
        changes: [{ kind: 'card.removed', key: 'decision_5' }],
      });
      listener!(removed(1));
      const written = (messages: SSEMessage[]) =>
        messages
          .filter((message) => message.event === 'card.updated')
          .map((message) => JSON.parse(String(message.data)));
      expect(written(toEditor)).toEqual([
        { cardKey: 'decision_5', userId: 'bob', userName: 'Bob' },
      ]);
      expect(written(toConfigurer)).toEqual([{ cardKey: 'decision_5' }]);
      // Forgotten once announced: the key, no longer held, needs both.
      listener!(removed(2));
      expect(written(toEditor).at(-1)).toEqual({ cardKey: 'decision_5' });
    } finally {
      events.dispose();
    }
  });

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
      editorPermits,
      { cardKey: 'decision_6', userId: 'admin', userName: 'Admin' },
    ],
    ['a reader', readerPermits, { cardKey: 'decision_6' }],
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
        ).connectionId;
        const six = events.connect(
          admin,
          editorPermits,
          testDelivery(onDecision6),
        ).connectionId;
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
        editorPermits,
        testDelivery(editorMessages),
      ).connectionId;
      const readerConn = events.connect(
        reader,
        readerPermits,
        testDelivery(readerMessages),
      ).connectionId;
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
      expect(latest('ready')).toEqual({
        connectionId: expect.any(String),
        actions: ['project.read', 'cards.write', 'configuration.write'],
      });
    } finally {
      events.dispose();
    }
  });

  test('a project has one set of events until it is dropped', async () => {
    // Each project's handle subscribes to its changes.
    const changes = { subscribe: () => () => {} };
    const directory = {
      openAsSystem: async (prefix: string) => {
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

      await directory.rename(
        'decision',
        'renamed',
        { kind: 'user', id: 'test', name: 'Test' },
        PERMIT_ALL,
      );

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
        editorPermits,
        testDelivery(aMessages),
      ).connectionId;
      const bConn = events.connect(
        b,
        editorPermits,
        testDelivery(),
      ).connectionId;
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
  test('announce the cards an event names, as its actor, until disposed', () => {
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
      editorPermits,
      testDelivery(messages),
    ).connectionId;
    events.update(connectionId, editor.id, 1, 'decision_5', 'viewing');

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
    ).toEqual([{ cardKey: 'decision_5', userId: 'bot', userName: 'Bot' }]);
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
    const { reader } = await connect(
      'irrelevant',
      createApp(provider, directoryOf(own)),
    );
    vi.advanceTimersByTime(50_000);
    const names = await drainEventNames(reader);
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
      editorPermits,
      testDelivery(observed),
    ).connectionId;
    return { events, observed, observer, rotating, observerConn };
  }

  test('a retiring connection keeps its presence: the observer sees no update, and the reconnecting connection is told the current list', () => {
    const { events, observed, observer, rotating, observerConn } = setup();
    try {
      const oldConn = events.connect(
        rotating,
        editorPermits,
        testDelivery(),
      ).connectionId;
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.update(oldConn, rotating.id, 1, 'decision_5', 'viewing');
      observed.length = 0;

      events.retire(oldConn);
      const newMessages: SSEMessage[] = [];
      const newConn = events.connect(
        rotating,
        editorPermits,
        testDelivery(newMessages),
      ).connectionId;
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
        editorPermits,
        testDelivery(),
      ).connectionId;
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');
      events.update(oldConn, rotating.id, 1, 'decision_5', 'editing');

      // Rotation: the old connection retires, the replacement comes back and
      // the user is no longer editing.
      events.retire(oldConn);
      const newConn = events.connect(
        rotating,
        editorPermits,
        testDelivery(),
      ).connectionId;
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
        editorPermits,
        testDelivery(),
      ).connectionId;
      const observerConn = events.connect(
        observer,
        editorPermits,
        testDelivery(observed),
      ).connectionId;
      events.update(oldConn, rotating.id, 1, 'decision_5', 'viewing');
      events.update(observerConn, observer.id, 1, 'decision_5', 'viewing');

      events.retire(oldConn);
      const newConn = events.connect(
        rotating,
        editorPermits,
        testDelivery(),
      ).connectionId;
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
      const cConn = events.connect(
        c,
        editorPermits,
        testDelivery(messages),
      ).connectionId;
      const otherOnFive = events.connect(
        other,
        editorPermits,
        testDelivery(),
      ).connectionId;
      const otherOnSix = events.connect(
        other,
        editorPermits,
        testDelivery(),
      ).connectionId;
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
    route: keyof typeof cardRoutes;
    body: () => unknown;
    notifies: number;
    prepare?: () => Promise<unknown>;
  }[] = [
    {
      field: 'nothing',
      route: 'move',
      body: () => ({ parent: 'decision_5' }),
      notifies: 0,
    },
    {
      field: 'state',
      route: 'transition',
      body: () => ({ transition: 'Approve' }),
      notifies: 1,
    },
    {
      field: 'content',
      route: 'content',
      body: () => ({ content: 'Edited body' }),
      notifies: 1,
    },
    {
      field: 'metadata',
      route: 'fields',
      body: () => ({ field: 'title', value: 'Edited title' }),
      notifies: 1,
    },
    {
      field: 'parent',
      route: 'move',
      body: () => ({ parent: 'decision_6' }),
      notifies: 1,
    },
    {
      field: 'index',
      route: 'move',
      body: () => ({ parent: 'decision_6', index: 0 }),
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
    'a write of $field notifies $notifies time(s)',
    async ({ route, body, notifies, prepare }) => {
      await prepare?.();
      notify.mockClear();
      expect((await writeCard(edited, route, body())).status).toBe(204);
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
