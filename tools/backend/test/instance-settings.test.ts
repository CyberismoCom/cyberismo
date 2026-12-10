// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { InstanceSettingsStore, Workspace } from '@cyberismo/data-handler';
import {
  applyInstanceSettingsChange,
  DEFAULT_INSTANCE_SETTINGS,
  type InstanceSettings,
  type InstanceSettingsChange,
  type ProjectList,
} from '@cyberismo/model';

import { createApp, type HostServices } from '../src/app.js';
import {
  MockAuthProvider,
  MOCK_ROLE_COOKIE,
  MockRole,
  mockRoleOf,
  mockRolePolicy,
} from '../src/auth/mock.js';
import type { AccessPolicy } from '../src/auth/policy.js';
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
    mockRolePolicy,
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

  test('refuses a change of more than 1000 projects', async () => {
    const store = memoryStore();
    const app = appWith({ settings: store });
    // Distinct valid prefixes: 'paaa', 'paab', ...
    const letters = (n: number) =>
      [676, 26, 1]
        .map((d) => String.fromCharCode(97 + (Math.floor(n / d) % 26)))
        .join('');
    const projects = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`p${letters(i)}`, null]),
      );
    const put = (count: number) =>
      send(app, 'admin', '/api/settings', 'PUT', { projects: projects(count) });
    expect((await put(1001)).status).toBe(400);
    expect(store.write).not.toHaveBeenCalled();
    expect((await put(1000)).status).toBe(200);
  });

  test('refuses who may not change them before reading the body', async () => {
    const store = memoryStore();
    const app = appWith({ settings: store });
    // Invalid, and larger than any change may be: still a 403.
    const huge = { projects: { x: 'y'.repeat(5 * 1024 * 1024) } };
    const refused = await send(app, 'editor', '/api/settings', 'PUT', huge);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'permission-denied' });
    // To an admin, the size alone refuses it.
    expect(
      (await send(app, 'admin', '/api/settings', 'PUT', huge)).status,
    ).toBe(413);
    expect(store.write).not.toHaveBeenCalled();
  });

  test('makes nothing read-only by itself', async () => {
    const app = appWith({
      settings: memoryStore({ readOnly: true, projects: {} }),
    });
    expect((await editCard(app, 'editor')).status).toBe(204);
  });

  test("applies once the host's policy reads it", async () => {
    // A host whose policy leaves a project the settings make read-only
    // only to be read, but by admins.
    const store = memoryStore();
    let settings = await store.read();
    const host: InstanceSettingsStore = {
      read: store.read,
      write: async (change) => (settings = await store.write(change)),
    };
    const policy: AccessPolicy = {
      ...mockRolePolicy,
      project: (user, prefix) => (request) =>
        mockRolePolicy.project(user, prefix)(request) &&
        (mockRoleOf(user) === MockRole.Admin ||
          !settings.projects[prefix]?.readOnly ||
          request.action === 'project.read'),
    };
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      policy,
      undefined,
      undefined,
      undefined,
      { settings: host },
    );
    expect((await editCard(app, 'editor')).status).toBe(204);
    await send(app, 'admin', '/api/settings', 'PUT', {
      projects: { decision: { readOnly: true } },
    });
    const denied = await editCard(app, 'editor');
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'permission-denied' });
    const listed = (await listAs(app, 'editor')).projects[0];
    expect(listed.actions).toEqual(['project.read']);
    expect((await editCard(app, 'admin')).status).toBe(204);
  });
});

describe('notices', () => {
  // A host that gives what it is asked for, recording the asking.
  const asked: (string | undefined)[] = [];
  const notices = async (project?: string) => {
    asked.push(project);
    return [
      { text: 'Maintenance tonight' },
      ...(project ? [{ text: `${project} moves`, project }] : []),
    ];
  };

  test('are served with only a host source', async () => {
    const app = appWith({ notices });
    expect((await configOf(app)).features).toEqual({
      settings: false,
      notices: true,
    });
    expect((await send(app, 'admin', '/api/settings')).status).toBe(404);
    const response = await send(
      app,
      'reader',
      '/api/projects/decision/notices',
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'host', text: 'decision moves', project: 'decision' },
    ]);
  });

  test("of the instance are its own only, the host's and the settings'", async () => {
    const app = appWith({
      notices,
      settings: memoryStore({
        readOnly: false,
        announcement: 'From the admins',
        projects: { decision: { readOnly: false, announcement: 'Decision' } },
      }),
    });
    asked.length = 0;
    const response = await send(app, 'reader', '/api/notices');
    expect(await response.json()).toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'admin', text: 'From the admins' },
    ]);
    expect(asked).toEqual([undefined]);
  });

  test("of a project add that project's, the host's and the settings'", async () => {
    const app = appWith({
      notices,
      settings: memoryStore({
        readOnly: false,
        announcement: 'From the admins',
        projects: {
          decision: { readOnly: false, announcement: 'Decision' },
          other: { readOnly: false, announcement: 'Other' },
        },
      }),
    });
    asked.length = 0;
    const response = await send(
      app,
      'reader',
      '/api/projects/decision/notices',
    );
    expect(await response.json()).toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'host', text: 'decision moves', project: 'decision' },
      { source: 'admin', text: 'From the admins' },
      { source: 'admin', text: 'Decision', project: 'decision' },
    ]);
    expect(asked).toEqual(['decision']);
  });

  test('of a project are not found by those who may not read it', async () => {
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      { project: () => () => false, directory: () => () => false },
      undefined,
      undefined,
      undefined,
      { notices },
    );
    asked.length = 0;
    const refused = await send(app, 'reader', '/api/projects/decision/notices');
    // As every route of a project the user may not read.
    expect(refused.status).toBe(404);
    expect(asked).toEqual([]);
    // The instance's are anyone's.
    expect((await send(app, 'reader', '/api/notices')).status).toBe(200);
  });

  test('of a project need project.read, not only something there', async () => {
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      {
        // Editing the cards, but not reading the project.
        project: () => (request) => request.action === 'cards.write',
        directory: () => () => false,
      },
      undefined,
      undefined,
      undefined,
      { notices },
    );
    asked.length = 0;
    const refused = await send(app, 'editor', '/api/projects/decision/notices');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      details: { action: 'project.read' },
    });
    expect(asked).toEqual([]);
  });

  test('of an unknown project are not found', async () => {
    const app = appWith({ notices });
    expect(
      (await send(app, 'reader', '/api/projects/nosuch/notices')).status,
    ).toBe(404);
  });

  test('need a user', async () => {
    const app = createApp(
      { authenticate: async () => null },
      directoryOf(ws),
      mockRolePolicy,
      undefined,
      undefined,
      undefined,
      { notices },
    );
    expect((await app.request('/api/notices')).status).toBe(401);
    expect((await app.request('/api/projects/decision/notices')).status).toBe(
      401,
    );
  });
});
