// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Workspace } from '@cyberismo/data-handler';

import { createApp, type HostServices } from '../src/app.js';
import {
  MockAuthProvider,
  MOCK_ROLE_COOKIE,
  mockRolePolicy,
} from '../src/auth/mock.js';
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

const send = (app: ReturnType<typeof createApp>, role: string, url: string) =>
  app.request(url, { headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` } });

const configOf = async (app: ReturnType<typeof createApp>) =>
  (await (await app.request('/api/config')).json()) as {
    features: { notices: boolean };
  };

test('without a host, no notices are served', async () => {
  const app = appWith();
  expect((await send(app, 'admin', '/api/notices')).status).toBe(404);
  expect(
    (await send(app, 'admin', '/api/workspaces/decision/notices')).status,
  ).toBe(404);
  expect((await configOf(app)).features).toEqual({ notices: false });
});

describe('notices', () => {
  // A host that gives what it is asked for, recording the asking.
  const asked: (string | undefined)[] = [];
  const notices = async (project?: string) => {
    asked.push(project);
    return [
      { text: 'Maintenance tonight', from: 'Host' },
      ...(project ? [{ text: `${project} moves`, project }] : []),
    ];
  };

  test('are served, and said to be in the config', async () => {
    const app = appWith({ notices });
    expect((await configOf(app)).features).toEqual({ notices: true });
    asked.length = 0;
    const instance = await send(app, 'reader', '/api/notices');
    expect(instance.status).toBe(200);
    expect(await instance.json()).toEqual([
      { text: 'Maintenance tonight', from: 'Host' },
    ]);
    const project = await send(app, 'reader', '/api/workspaces/decision/notices');
    expect(await project.json()).toEqual([
      { text: 'Maintenance tonight', from: 'Host' },
      { text: 'decision moves', project: 'decision' },
    ]);
    expect(asked).toEqual([undefined, 'decision']);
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
    const refused = await send(app, 'reader', '/api/workspaces/decision/notices');
    // As every route of a project the user may not read.
    expect(refused.status).toBe(404);
    expect(asked).toEqual([]);
    // Nor the instance's, without the right to read anything.
    const instance = await send(app, 'reader', '/api/notices');
    expect(instance.status).toBe(403);
    expect(await instance.json()).toMatchObject({
      details: { action: 'project.read' },
    });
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
    const refused = await send(app, 'editor', '/api/workspaces/decision/notices');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      details: { action: 'project.read' },
    });
    expect(asked).toEqual([]);
  });

  test('are not served by a static export, even when given', async () => {
    const app = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      mockRolePolicy,
      undefined,
      ['decision'],
      undefined,
      { notices },
    );
    asked.length = 0;
    expect((await send(app, 'admin', '/api/notices')).status).toBe(404);
    expect(
      (await send(app, 'admin', '/api/workspaces/decision/notices')).status,
    ).toBe(404);
    expect((await configOf(app)).features).toEqual({ notices: false });
    expect(asked).toEqual([]);
  });

  test('of an unknown project are not found', async () => {
    const app = appWith({ notices });
    expect(
      (await send(app, 'reader', '/api/workspaces/nosuch/notices')).status,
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
    expect((await app.request('/api/workspaces/decision/notices')).status).toBe(
      401,
    );
  });
});
