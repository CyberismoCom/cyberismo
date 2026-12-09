// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { QueryResult, ResourceTreeNode } from '@cyberismo/model';
import { createApp } from '../src/app.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import { createTempTestData, cleanupTempTestData } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

let app: ReturnType<typeof createApp>;
let tempTestDataPath: string;

beforeAll(async () => {
  process.argv = [];
  tempTestDataPath = await createTempTestData('decision-records');
  const ws = await openTestWorkspace(tempTestDataPath);
  // decision_6 is hidden from the tree view.
  await ws.resources.create('hide', 'calculations', {});
  await ws.changes.apply({
    kind: 'edit',
    target: { prefix: 'decision', type: 'calculations', identifier: 'hide' },
    updateKey: { key: 'content', subKey: 'calculation' },
    operation: {
      name: 'change',
      to: 'hiddenInTreeView(decision_6).\n',
    },
  });
  app = createApp(new MockAuthProvider(), directoryOf(ws));
});

afterAll(async () => {
  await cleanupTempTestData(tempTestDataPath);
});

const flat = (nodes: QueryResult<'tree'>[]): QueryResult<'tree'>[] =>
  nodes.flatMap((node) => [node, ...flat(node.children ?? [])]);

test('GET /tree gives the app the hidden cards too, marked as hidden', async () => {
  const response = await app.request('/api/workspaces/decision/tree');
  expect(response.status).toBe(200);

  const cards = flat((await response.json()) as QueryResult<'tree'>[]);
  expect(
    Object.fromEntries(cards.map((card) => [card.key, card.isHidden])),
  ).toMatchObject({ decision_5: false, decision_6: true });
});

test('GET /resources/tree gives the project, its resources and template cards', async () => {
  const response = await app.request('/api/workspaces/decision/resources/tree');
  expect(response.status).toBe(200);

  const tree = (await response.json()) as ResourceTreeNode[];
  expect(tree[0]).toMatchObject({
    type: 'general',
    data: { cardKeyPrefix: 'decision' },
  });
  const group = (name: string) =>
    tree.find((node) => node.type === 'resourceGroup' && node.name === name);
  expect(group('workflows')).toMatchObject({
    children: [
      {
        type: 'module',
        name: 'project',
        readOnly: false,
        children: expect.arrayContaining([
          expect.objectContaining({
            name: 'decision/workflows/decision',
            type: 'workflows',
          }),
        ]),
      },
    ],
  });
  expect(group('templates')).toMatchObject({
    children: [
      {
        children: expect.arrayContaining([
          expect.objectContaining({
            name: 'decision/templates/decision',
            children: [expect.objectContaining({ type: 'card' })],
          }),
        ]),
      },
    ],
  });
});
