// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// POST /api/workspaces end to end: response, created files and commits,
// offline, outside any repository.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { localFolder, PERMIT_ALL } from '@cyberismo/data-handler';
import { createApp } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import {
  isolatedGitEnv,
  OFFLINE_EGRESS_PROXY,
  projectSnapshot,
} from '../../data-handler/test/helpers/project-snapshot.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyberismo-create-project-'));
  for (const [name, value] of Object.entries(await isolatedGitEnv(root))) {
    vi.stubEnv(name, value);
  }
  // Read at this file's first fetch and kept; every test sets the same one.
  vi.stubEnv('CYBERISMO_EGRESS_PROXY', OFFLINE_EGRESS_PROXY);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('POST /api/workspaces', { timeout: 30_000 }, () => {
  test.each([
    ['without autocommit', false],
    ['with autocommit', true],
  ])('%s', async (_, autocommit) => {
    const { directory } = await localFolder(root, { autocommit });
    const app = createApp(
      new MockAuthProvider({ name: 'Bea', email: 'bea@example.com' }),
      directory,
      undefined,
      undefined,
      root,
    );

    const response = await app.request('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Golden Project',
        prefix: 'gold',
        category: 'Testing',
        description: 'A golden project',
      }),
    });

    expect({
      status: response.status,
      body: await response.json(),
      listed: await directory.list(() => PERMIT_ALL),
      ...(await projectSnapshot(join(root, 'gold'))),
    }).toMatchSnapshot();
  });

  test('a reader may not create or clone a project', async () => {
    const { directory } = await localFolder(root);
    const app = createApp(
      new MockAuthProvider(),
      directory,
      undefined,
      undefined,
      root,
    );
    const as = (role: string, url: string, body?: object) =>
      app.request(url, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${MOCK_ROLE_COOKIE}=${role}`,
        },
        ...(body && { body: JSON.stringify(body) }),
      });

    const create = { name: 'Reader Project', prefix: 'read' };
    expect((await as('reader', '/api/workspaces', create)).status).toBe(403);
    expect(
      (
        await as('reader', '/api/workspaces/clone', {
          url: 'https://example.com/repo.git',
        })
      ).status,
    ).toBe(403);
    expect(await directory.list(() => PERMIT_ALL)).toEqual([]);

    const list = async (role: string) =>
      (await (await as(role, '/api/workspaces')).json()).actions;
    expect(await list('reader')).toEqual([]);
    expect(await list('editor')).toEqual(['projects.create']);
    expect(await list('admin')).toEqual(['projects.create']);
  });

  test('an editor creates a project', async () => {
    const { directory } = await localFolder(root);
    const app = createApp(
      new MockAuthProvider(),
      directory,
      undefined,
      undefined,
      root,
    );
    const response = await app.request('/api/workspaces', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: `${MOCK_ROLE_COOKIE}=editor`,
      },
      body: JSON.stringify({ name: 'Editor Project', prefix: 'edit' }),
    });
    expect(response.status).toBe(201);
    expect(
      (await directory.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toEqual(['edit']);
  });
});
