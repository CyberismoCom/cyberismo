// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Workspace } from '@cyberismo/data-handler';
import { roleApp, setPolicy } from './helpers/policy.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

let app: ReturnType<typeof roleApp>;
let ws: Workspace;
let tempTestDataPath: string;

beforeAll(async () => {
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
  app = roleApp(new MockAuthProvider(), directoryOf(ws));
});

afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

const base = '/api/workspaces/decision';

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
// An attachment upload to a card.
const upload = (role: string, card = 'decision_5') => {
  const form = new FormData();
  form.append('files', new File(['attached'], `by-${role}.txt`));
  return new Request(`http://localhost${base}/cards/${card}/attachments`, {
    method: 'POST',
    headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` },
    body: form,
  });
};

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

  // The route looks up which container holds the card, which reads the
  // project, before it writes the card.
  test('a card write by key needs the read permit too', async () => {
    const writeOnly = roleApp(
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
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      details: { action: 'project.read' },
    });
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

  // Every route that writes a card by its key, on the template card
  // decision_1.
  const templateCard = '/cards/decision_1';
  const link = {
    toCard: 'decision_6',
    linkType: 'decision/linkTypes/test',
    direction: 'outbound',
  };
  const TEMPLATE_CARD_WRITES: [string, (role: string) => Promise<Response>][] =
    [
      [
        'PUT content',
        (role) =>
          send(role, `${templateCard}/content`, 'PUT', { content: 'x' }),
      ],
      [
        'PATCH fields',
        (role) =>
          send(role, `${templateCard}/fields`, 'PATCH', {
            field: 'title',
            value: `by ${role}`,
          }),
      ],
      [
        'POST move',
        (role) =>
          send(role, `${templateCard}/move`, 'POST', { parent: 'root' }),
      ],
      ['DELETE card', (role) => send(role, templateCard, 'DELETE')],
      [
        'POST attachments',
        async (role) => app.request(upload(role, 'decision_1')),
      ],
      [
        'DELETE attachment',
        (role) => send(role, `${templateCard}/attachments/a.txt`, 'DELETE'),
      ],
      [
        'POST links',
        (role) => send(role, `${templateCard}/links`, 'POST', link),
      ],
      [
        'DELETE links',
        (role) => send(role, `${templateCard}/links`, 'DELETE', link),
      ],
      [
        'PUT links',
        (role) =>
          send(role, `${templateCard}/links`, 'PUT', {
            ...link,
            description: 'x',
            previousToCard: link.toCard,
            previousLinkType: link.linkType,
            previousDirection: 'outbound',
          }),
      ],
    ];

  test.each(TEMPLATE_CARD_WRITES)(
    '%s on a template card is refused to an editor as configuration',
    async (_, write) => {
      const denied = await write('editor');
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        details: { action: 'configuration.write' },
      });
    },
  );

  test('an admin writes a template card', async () => {
    const response = await send('admin', `${templateCard}/fields`, 'PATCH', {
      field: 'title',
      value: 'by admin',
    });
    expect(response.status).toBe(204);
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

  test("asks a policy's connectorRoutes only for a connector", async () => {
    // A policy whose connector rule alone would let anyone configure.
    const lenient = roleApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: () => (request) => request.action === 'project.read',
        directory: () => () => false,
        connectorRoutes: () => (request) =>
          request.action === 'configuration.write',
      },
    );
    const post = (role: string, identifier: string) =>
      lenient.request(`${base}/calculations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${MOCK_ROLE_COOKIE}=${role}`,
        },
        body: JSON.stringify({ identifier }),
      });
    const byReader = await post('reader', 'byReader');
    expect(byReader.status).toBe(403);
    expect(await byReader.json()).toMatchObject({
      details: { action: 'configuration.write' },
    });
    expect((await post('connector', 'byConnector')).status).toBe(200);
  });

  test('without connectorRoutes, the connector routes are like any other', async () => {
    const withProject = (permitted: string[]) =>
      roleApp(
        new MockAuthProvider(),
        directoryOf(ws),
        undefined,
        undefined,
        undefined,
        {
          project: () => (request) => permitted.includes(request.action),
          directory: () => () => false,
        },
      ).request(`${base}/calculations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie: `${MOCK_ROLE_COOKIE}=connector`,
        },
        body: JSON.stringify({ identifier: `by${permitted.length}` }),
      });
    expect((await withProject(['configuration.write'])).status).toBe(200);
    const denied = await withProject(['project.read']);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      details: { action: 'configuration.write' },
    });
    // Permitted nothing, the project is unknown to it.
    expect((await withProject([])).status).toBe(404);
  });

  // The test policy reads the freeze at each check, on the connector routes
  // too.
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

    // Changing the configuration without cards.write covers template cards;
    // reading finds the card's container.
    const configuring = roleApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      {
        project: () => (request) =>
          request.action === 'configuration.write' ||
          request.action === 'project.read',
        directory: () => () => false,
      },
    );
    const toTemplate = upload('reader', 'decision_1');
    expect((await configuring.request(toTemplate)).status).toBe(200);
    const toProject = upload('reader');
    const refusedToProject = await configuring.request(toProject);
    expect(refusedToProject.status).toBe(403);
    expect(await refusedToProject.json()).toMatchObject({
      details: { action: 'cards.write' },
    });
    expect(toProject.bodyUsed).toBe(false);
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
        await app.request('/api/workspaces', {
          headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` },
        })
      ).json();
    expect((await list('reader')).projects).toHaveLength(1);
    // A connector changes calculations, but reads nothing.
    expect((await list('connector')).projects).toEqual([]);

    const grantingNothing = roleApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      { project: () => () => false, directory: () => () => false },
    );
    const response = await grantingNothing.request('/api/workspaces');
    expect((await response.json()).projects).toEqual([]);
  });

  test('no route checks a role of its own', async () => {
    const routes = path.resolve(import.meta.dirname, '../src/routes');
    const files = await readdir(routes, { recursive: true });
    const checking: string[] = [];
    for (const file of files.filter((name) => name.endsWith('.ts'))) {
      const source = await readFile(path.join(routes, file), 'utf-8');
      if (/requireRole|isAtLeastRole|MockRole\.|\.role\b/.test(source)) {
        checking.push(file);
      }
    }
    expect(checking).toEqual([]);
  });
});
