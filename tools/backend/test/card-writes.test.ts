// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Workspace } from '@cyberismo/data-handler';
import { createApp } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

const base = '/api/workspaces/decision/cards';

let app: ReturnType<typeof createApp>;
let ws: Workspace;
let tempTestDataPath: string;
// A card of the decision workflow under decision_5, in state Draft.
let card: string;

beforeEach(async () => {
  tempTestDataPath = await createTempTestData('decision-records');
  ws = await openTestWorkspace(tempTestDataPath);
  app = createApp(new MockAuthProvider(), directoryOf(ws));
  [{ key: card }] = await ws.cards.create(
    'decision/templates/decision',
    'decision_5',
  );
});

afterEach(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

const send = (path: string, method: string, body: unknown, role = 'editor') =>
  app.request(`${base}/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      cookie: `${MOCK_ROLE_COOKIE}=${role}`,
    },
    body: JSON.stringify(body),
  });

describe('PUT /cards/:key/content', () => {
  test('replaces the content and answers with no body', async () => {
    const response = await send(`${card}/content`, 'PUT', {
      content: 'New body',
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await ws.cards.details(card)).content).toBe('New body');
  });

  test.each([{}, { content: 1 }])('refuses the body %j', async (body) => {
    expect((await send(`${card}/content`, 'PUT', body)).status).toBe(400);
  });
});

describe('PATCH /cards/:key/fields', () => {
  test('changes the field and answers with no body', async () => {
    const response = await send(`${card}/fields`, 'PATCH', {
      field: 'labels',
      value: ['one', 'two'],
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await ws.cards.details(card)).metadata?.labels).toEqual([
      'one',
      'two',
    ]);
  });

  test.each([
    {},
    { field: 'title' },
    { field: '', value: 'x' },
    { field: 'title', value: { nested: true } },
    { field: 'title', value: 'x', labels: [] },
    { title: 'x' },
  ])('refuses the body %j', async (body) => {
    expect((await send(`${card}/fields`, 'PATCH', body)).status).toBe(400);
  });

  test('is refused to a reader', async () => {
    const response = await send(
      `${card}/fields`,
      'PATCH',
      { field: 'title', value: 'x' },
      'reader',
    );
    expect(response.status).toBe(403);
  });
});

describe('POST /cards/:key/transition', () => {
  test('transitions the card and answers with no body', async () => {
    const response = await send(`${card}/transition`, 'POST', {
      transition: 'Approve',
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await ws.cards.details(card)).metadata?.workflowState).toBe(
      'Approved',
    );
  });

  test.each([{}, { transition: '' }, { state: 'Approve' }])(
    'refuses the body %j',
    async (body) => {
      expect((await send(`${card}/transition`, 'POST', body)).status).toBe(400);
    },
  );
});

describe('POST /cards/:key/move', () => {
  const children = async (parent: string) =>
    (await ws.cards.details(parent)).children;
  const rank = async (key: string) =>
    (await ws.cards.details(key)).metadata!.rank;

  test('moves the card under another parent', async () => {
    const response = await send(`${card}/move`, 'POST', { parent: 'root' });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect((await ws.cards.details(card)).parent).toBe('root');
    expect(await children('decision_5')).not.toContain(card);
  });

  test('moves the card under another parent at a position', async () => {
    const [{ key: sibling }] = await ws.cards.create(
      'decision/templates/decision',
      'decision_6',
    );

    const response = await send(`${card}/move`, 'POST', {
      parent: 'decision_6',
      index: 0,
    });

    expect(response.status).toBe(204);
    expect((await ws.cards.details(card)).parent).toBe('decision_6');
    expect((await rank(card)) < (await rank(sibling))).toBe(true);
  });

  // The move and its position are one data-handler write, not a move and a
  // separate rank.
  test('moves the card to a position in one write', async () => {
    const cards = Object.getPrototypeOf(ws.cards);
    const move = vi.spyOn(cards, 'move');
    const rankAt = vi.spyOn(cards, 'rankAt');
    try {
      const response = await send(`${card}/move`, 'POST', {
        parent: 'decision_6',
        index: 0,
      });

      expect(response.status).toBe(204);
      expect(move.mock.calls).toEqual([[card, 'decision_6', 0]]);
      expect(rankAt).not.toHaveBeenCalled();
    } finally {
      move.mockRestore();
      rankAt.mockRestore();
    }
  });

  test.each([
    {},
    { index: 0 },
    { parent: 'root', index: 1.5 },
    { parent: 'root', index: -1 },
  ])('refuses the body %j', async (body) => {
    expect((await send(`${card}/move`, 'POST', body)).status).toBe(400);
  });
});

describe('PUT /cards/:key/links', () => {
  const described = 'decision/linkTypes/test';
  const typed = 'decision/linkTypes/testTypes';
  const links = async (key: string) =>
    (await ws.cards.details(key)).metadata?.links;

  test('changes the link given by the previous fields into the new one', async () => {
    await ws.cards.addLink('decision_5', 'decision_6', described, 'why');

    const response = await send('decision_5/links', 'PUT', {
      toCard: card,
      linkType: typed,
      direction: 'inbound',
      previousToCard: 'decision_6',
      previousLinkType: described,
      previousDirection: 'outbound',
      previousDescription: 'why',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      message: 'Link updated successfully',
    });
    expect(await links('decision_5')).toEqual([]);
    expect(await links(card)).toEqual([
      { linkType: typed, cardKey: 'decision_5' },
    ]);
  });
});

// A link from the template card decision_1 to the project card decision_5,
// from before such links were refused, is stored on decision_1, though
// decision_5's page shows it as inbound.
describe('a link stored on a template card, shown on a project card', () => {
  const linkType = 'decision/linkTypes/test';
  const inbound = { toCard: 'decision_1', linkType, direction: 'inbound' };
  const links = async (key: string) =>
    (await ws.cards.details(key)).metadata?.links;

  // Writes the link into the project's files and opens it again.
  async function withLink() {
    const index = join(
      tempTestDataPath,
      '.cards/local/templates/decision/c/decision_1/index.json',
    );
    const metadata = JSON.parse(await readFile(index, 'utf-8'));
    metadata.links = [{ linkType, cardKey: 'decision_5' }];
    await writeFile(index, JSON.stringify(metadata, null, 4));
    ws = await openTestWorkspace(tempTestDataPath);
    app = createApp(new MockAuthProvider(), directoryOf(ws));
  }

  const refusedToEditor = async (method: string, body: object) => {
    const denied = await send('decision_5/links', method, body);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      details: { action: 'configuration.write' },
    });
  };

  test('POST is written as configuration, on the template card', async () => {
    await refusedToEditor('POST', inbound);
    // Which the domain then refuses: links do not cross containers.
    const response = await send('decision_5/links', 'POST', inbound, 'admin');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'container-mismatch',
    });
  });

  test('DELETE removes it through the template card', async () => {
    await withLink();
    await refusedToEditor('DELETE', inbound);
    const response = await send('decision_5/links', 'DELETE', inbound, 'admin');
    expect(response.status).toBe(200);
    expect(await links('decision_1')).toEqual([]);
  });

  test('PUT goes through the card the link is stored on', async () => {
    await withLink();
    const edit = {
      ...inbound,
      description: 'why',
      previousToCard: 'decision_1',
      previousLinkType: linkType,
      previousDirection: 'inbound',
    };
    await refusedToEditor('PUT', edit);
    const response = await send('decision_5/links', 'PUT', edit, 'admin');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'container-mismatch',
    });
  });
});
