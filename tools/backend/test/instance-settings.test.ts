// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import type { InstanceSettingsStore, Workspace } from '@cyberismo/data-handler';
import {
  applyInstanceSettingsChange,
  DEFAULT_INSTANCE_SETTINGS,
  type InstanceSettings,
  type InstanceSettingsChange,
  type ProjectList,
} from '@cyberismo/model';
import { createApp, type HostServices } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import {
  InstanceSettingsFreeze,
  MAX_AGE_MS,
} from '../src/instance-settings.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

let ws: Workspace;
let tempTestDataPath: string;

beforeAll(async () => {
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
});

afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

afterEach(() => {
  vi.useRealTimers();
});

function memoryStore(initial: InstanceSettings = DEFAULT_INSTANCE_SETTINGS) {
  let settings = initial;
  return {
    read: vi.fn(async () => settings),
    write: vi.fn(async (change: InstanceSettingsChange) => {
      settings = applyInstanceSettingsChange(settings, change);
      return settings;
    }),
    // Changed elsewhere, not through the server.
    set(next: InstanceSettings) {
      settings = next;
    },
  } satisfies InstanceSettingsStore & Record<string, unknown>;
}

const appWith = (host: HostServices = {}) =>
  createApp(
    new MockAuthProvider(),
    directoryOf(ws),
    undefined,
    undefined,
    undefined,
    undefined,
    host,
  );

const send = (
  app: ReturnType<typeof createApp>,
  role: string,
  url: string,
  method = 'GET',
  body?: unknown,
) =>
  app.request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      cookie: `${MOCK_ROLE_COOKIE}=${role}`,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

const editCard = (app: ReturnType<typeof createApp>, role: string) =>
  send(app, role, '/api/projects/decision/cards/decision_5/fields', 'PATCH', {
    field: 'title',
    value: `by ${role}`,
  });

const configOf = async (app: ReturnType<typeof createApp>) =>
  (await (await app.request('/api/config')).json()) as {
    features: { settings: boolean; notices: boolean };
  };

const listAs = async (app: ReturnType<typeof createApp>, role: string) =>
  (await (await send(app, role, '/api/projects')).json()) as ProjectList;

describe('without a host', () => {
  const app = () => appWith();

  test('serves neither settings nor notices', async () => {
    expect((await send(app(), 'admin', '/api/settings')).status).toBe(404);
    expect((await send(app(), 'admin', '/api/notices')).status).toBe(404);
    expect((await configOf(app())).features).toEqual({
      settings: false,
      notices: false,
    });
  });

  test('reports no settings.write', async () => {
    expect((await listAs(app(), 'admin')).actions).not.toContain(
      'settings.write',
    );
  });
});

describe('with a settings store', () => {
  test('says so in the config, and reports settings.write to admins', async () => {
    const app = appWith({ settings: memoryStore() });
    expect((await configOf(app)).features).toEqual({
      settings: true,
      notices: true,
    });
    expect((await listAs(app, 'admin')).actions).toContain('settings.write');
    expect((await listAs(app, 'editor')).actions).not.toContain(
      'settings.write',
    );
  });

  test('lets an admin read and change the settings', async () => {
    const store = memoryStore();
    const app = appWith({ settings: store });
    const changed = await send(app, 'admin', '/api/settings', 'PUT', {
      announcement: 'Hello',
      projects: { decision: { readOnly: true } },
    });
    expect(changed.status).toBe(200);
    const expected = {
      readOnly: false,
      announcement: 'Hello',
      projects: { decision: { readOnly: true } },
    };
    expect(await changed.json()).toEqual(expected);
    const read = await send(app, 'admin', '/api/settings');
    expect(await read.json()).toEqual(expected);
  });

  test.each(['reader', 'editor'])(
    'refuses a %s with permission-denied',
    async (role) => {
      const store = memoryStore();
      const app = appWith({ settings: store });
      for (const response of [
        await send(app, role, '/api/settings'),
        await send(app, role, '/api/settings', 'PUT', { readOnly: true }),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({
          code: 'permission-denied',
          details: { action: 'settings.write' },
        });
      }
      expect(store.write).not.toHaveBeenCalled();
    },
  );

  test.each([
    { readOnly: 'yes' },
    { unknown: true },
    { projects: { 'Not A Prefix': { readOnly: true } } },
    { projects: { decision: { readOnly: true, extra: 1 } } },
    { announcement: 'x'.repeat(2001) },
  ])('refuses an invalid change %j with 400', async (body) => {
    const store = memoryStore();
    const app = appWith({ settings: store });
    expect(
      (await send(app, 'admin', '/api/settings', 'PUT', body)).status,
    ).toBe(400);
    expect(store.write).not.toHaveBeenCalled();
  });

  test('a project it makes read-only lets an editor only read, at once', async () => {
    const app = appWith({ settings: memoryStore() });
    expect((await editCard(app, 'editor')).status).toBe(204);
    await send(app, 'admin', '/api/settings', 'PUT', {
      projects: { decision: { readOnly: true } },
    });
    const denied = await editCard(app, 'editor');
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'permission-denied' });
    expect(
      (await send(app, 'editor', '/api/projects/decision/cards/decision_5'))
        .status,
    ).toBe(200);
    expect((await listAs(app, 'editor')).projects[0].actions).toEqual([
      'project.read',
    ]);
    // Admins lift freezes, so they still write.
    expect((await editCard(app, 'admin')).status).toBe(204);
  });

  test('a project it makes read-only refuses a connector', async () => {
    const app = appWith({
      settings: memoryStore({
        readOnly: false,
        projects: { decision: { readOnly: true } },
      }),
    });
    await vi.waitFor(async () => {
      const created = await send(
        app,
        'connector',
        '/api/projects/decision/calculations',
        'POST',
        { identifier: 'frozen' },
      );
      // It may do nothing there, so the project is unknown to it.
      expect(created.status).toBe(404);
    });
  });

  test('a read-only instance lets an editor create no project', async () => {
    const store = memoryStore({ readOnly: true, projects: {} });
    const app = appWith({ settings: store });
    await vi.waitFor(() => expect(store.read).toHaveBeenCalled());
    await vi.waitFor(async () =>
      expect((await editCard(app, 'editor')).status).toBe(403),
    );
    expect((await listAs(app, 'editor')).actions).toEqual([]);
  });

  test('applies on top of a policy the host gives', async () => {
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: () => () => true,
        directory: () => () => false,
      },
      { settings: memoryStore({ readOnly: true, projects: {} }) },
    );
    await vi.waitFor(async () =>
      expect((await editCard(app, 'admin')).status).toBe(403),
    );
  });
});

describe('InstanceSettingsFreeze', () => {
  test('reads a change made elsewhere once the settings are old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = memoryStore();
    const freeze = new InstanceSettingsFreeze(store);
    await freeze.refresh();
    store.set({ readOnly: false, projects: { a: { readOnly: true } } });
    expect(freeze.project('a')).toBe(false);
    vi.advanceTimersByTime(MAX_AGE_MS + 1);
    // The check that finds them old asks again, and answers from what it had.
    expect(freeze.project('a')).toBe(false);
    await vi.waitFor(() => expect(freeze.project('a')).toBe(true));
    expect(freeze.project('b')).toBe(false);
    expect(freeze.instance()).toBe(false);
  });

  test('keeps the settings last seen while the store fails', async () => {
    const store = memoryStore({ readOnly: true, projects: {} });
    const freeze = new InstanceSettingsFreeze(store);
    await freeze.refresh();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    store.read.mockRejectedValue(new Error('down'));
    await freeze.refresh();
    expect(freeze.instance()).toBe(true);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('notices', () => {
  const notices = async () => [
    { text: 'Maintenance tonight' },
    { text: 'Decision moves', project: 'decision' },
    { text: 'Other moves', project: 'other' },
  ];

  test('are served with only a host source', async () => {
    const app = appWith({ notices });
    expect((await configOf(app)).features).toEqual({
      settings: false,
      notices: true,
    });
    expect((await send(app, 'admin', '/api/settings')).status).toBe(404);
    const response = await send(app, 'reader', '/api/notices?project=decision');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'host', text: 'Decision moves', project: 'decision' },
    ]);
  });

  test("merge the host's with the settings' announcements", async () => {
    const app = appWith({
      notices,
      settings: memoryStore({
        readOnly: false,
        announcement: 'From the admins',
        projects: { decision: { readOnly: false, announcement: 'Decision' } },
      }),
    });
    const response = await send(app, 'reader', '/api/notices');
    expect(await response.json()).toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'host', text: 'Decision moves', project: 'decision' },
      { source: 'host', text: 'Other moves', project: 'other' },
      { source: 'admin', text: 'From the admins' },
      { source: 'admin', text: 'Decision', project: 'decision' },
    ]);
  });

  test('of a project are given only to those who may read it', async () => {
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: (_user, prefix) => (request) =>
          prefix === 'decision' && request.action === 'project.read',
        directory: () => () => false,
      },
      { notices },
    );
    const response = await send(app, 'reader', '/api/notices');
    expect(
      ((await response.json()) as { project?: string }[]).map(
        (notice) => notice.project,
      ),
    ).toEqual([undefined, 'decision']);
  });

  test('need a user', async () => {
    const app = createApp(
      { authenticate: async () => null },
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      undefined,
      { notices },
    );
    expect((await app.request('/api/notices')).status).toBe(401);
  });
});
