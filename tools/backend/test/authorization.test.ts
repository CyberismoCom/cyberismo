// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Workspace } from '@cyberismo/data-handler';
import { createApp } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import { setPolicy } from '../src/overlay.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

let app: ReturnType<typeof createApp>;
let ws: Workspace;
let tempTestDataPath: string;

beforeAll(async () => {
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
  app = createApp(new MockAuthProvider(), directoryOf(ws));
});

afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

const base = '/api/projects/decision';

const send = (role: string, url: string, method = 'GET', body?: unknown) =>
  app.request(`${base}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      cookie: `${MOCK_ROLE_COOKIE}=${role}`,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

// A change to a project card, and one to the project's configuration.
const editCard = (role: string) =>
  send(role, '/cards/decision_5/fields', 'PATCH', {
    field: 'title',
    value: `by ${role}`,
  });
const changeSettings = (role: string) =>
  send(role, '/project', 'PATCH', { description: `by ${role}` });

describe('data-handler decides, and the backend answers 403', () => {
  test('a reader reads, and may not change a card', async () => {
    expect((await send('reader', '/cards/decision_5')).status).toBe(200);
    const denied = await editCard('reader');
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      code: 'permission-denied',
      details: { action: 'cards.write' },
    });
  });

  // A card write answers without the card, so it needs only cards.write.
  test('a card write needs no read permit', async () => {
    const writeOnly = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: () => (request) => request.action === 'cards.write',
        directory: () => () => false,
      },
    );
    const response = await writeOnly.request(
      `${base}/cards/decision_5/fields`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${MOCK_ROLE_COOKIE}=editor`,
        },
        body: JSON.stringify({ field: 'title', value: 'by a writer' }),
      },
    );
    expect(response.status).toBe(204);
  });

  test('a frozen project refuses an editor its writes, not an admin', async () => {
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    try {
      expect((await editCard('editor')).status).toBe(403);
      expect((await editCard('admin')).status).toBe(204);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  test('a connector creates calculations, and reads nothing', async () => {
    const created = await send('connector', '/calculations', 'POST', {
      identifier: 'by-connector',
    });
    expect(created.status).toBe(200);
    // Elsewhere it may do nothing, so the project is unknown to it.
    expect((await send('connector', '/cards/decision_5')).status).toBe(404);
    expect((await changeSettings('connector')).status).toBe(404);
  });

  test('a connector uses only its two routes', async () => {
    const created = await send('connector', '/calculations', 'POST', {
      identifier: 'kept',
    });
    expect(created.status).toBe(200);
    // Not even to delete the calculation it created.
    const removed = await send(
      'connector',
      '/resources/decision/calculations/kept',
      'DELETE',
    );
    expect(removed.status).toBe(404);
  });

  test('a connector changes nothing in a frozen project', async () => {
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    try {
      const created = await send('connector', '/calculations', 'POST', {
        identifier: 'frozen',
      });
      expect(created.status).toBe(404);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  test('a reader or an editor may not rename the project', async () => {
    for (const role of ['reader', 'editor']) {
      const denied = await send(role, '/project/prefix', 'PUT', {
        cardKeyPrefix: 'renamed',
      });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        details: { action: 'configuration.write' },
      });
    }
  });

  test('an attachment is refused before its upload is read', async () => {
    const upload = (role: string, card = 'decision_5') => {
      const form = new FormData();
      form.append('files', new File(['attached'], `by-${role}.txt`));
      return new Request(`http://localhost${base}/cards/${card}/attachments`, {
        method: 'POST',
        headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` },
        body: form,
      });
    };
    const refused = upload('reader');
    const denied = await app.request(refused);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      details: { action: 'cards.write' },
    });
    expect(refused.bodyUsed).toBe(false);

    const request = upload('editor');
    expect((await app.request(request)).status).toBe(200);
    expect(request.bodyUsed).toBe(true);

    // Changing the configuration without cards.write covers template cards.
    const configuring = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: () => (request) => request.action === 'configuration.write',
        directory: () => () => false,
      },
    );
    const toTemplate = upload('reader', 'decision_1');
    expect((await configuring.request(toTemplate)).status).toBe(200);
  });

  test.each(['/project/hubs', '/project/modules/importable'])(
    '%s is looked up only by those who may change the configuration',
    async (url) => {
      expect((await send('reader', url)).status).toBe(403);
      expect((await send('editor', url)).status).toBe(403);
      expect((await send('admin', url)).status).toBe(200);
    },
  );
});

describe('the endpoints that are not data-handler operations', () => {
  test('the event stream is unknown to a connector', async () => {
    const stream = await send('connector', '/events');
    expect(stream.status).toBe(404);
  });

  test('a project list lists the projects the user may read', async () => {
    const list = async (role: string) =>
      (
        await app.request('/api/projects', {
          headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` },
        })
      ).json();
    expect((await list('reader')).projects).toHaveLength(1);
    // A connector changes calculations, but reads nothing.
    expect((await list('connector')).projects).toEqual([]);

    const grantingNothing = createApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      { project: () => () => false, directory: () => () => false },
    );
    const response = await grantingNothing.request('/api/projects');
    expect((await response.json()).projects).toEqual([]);
  });

  test('no route checks a role of its own', async () => {
    const routes = path.resolve(import.meta.dirname, '../src/routes');
    const files = await readdir(routes, { recursive: true });
    const checking: string[] = [];
    for (const file of files.filter((name) => name.endsWith('.ts'))) {
      const source = await readFile(path.join(routes, file), 'utf-8');
      if (/requireRole|isAtLeastRole|UserRole\.|\.role\b/.test(source)) {
        checking.push(file);
      }
    }
    // The MCP route reads the role only to say whether a connector acts.
    expect(checking).toEqual([path.join('mcp', 'index.ts')]);
  });
});
