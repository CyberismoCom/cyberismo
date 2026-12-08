// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, test, describe, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import { createTempTestFolder } from './test-utils.js';
import { rm } from 'node:fs/promises';
import { localFolder } from '@cyberismo/data-handler';

describe('multi-project routing', () => {
  let app: ReturnType<typeof createApp>;
  let folder: string;

  beforeAll(async () => {
    process.argv = [];
    folder = await createTempTestFolder('decision-records', 'minimal');
    const { directory } = await localFolder(folder);

    // The folder as multiProjectRoot enables project creation
    app = createApp(
      new MockAuthProvider(),
      directory,
      undefined,
      undefined,
      folder,
    );
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  test('GET /api/workspaces lists both projects', async () => {
    const response = await app.request('/api/workspaces');
    expect(response.status).toBe(200);
    const result = (await response.json()) as {
      projects: { prefix: string; name: string }[];
      actions: string[];
    };
    expect(result.projects).toHaveLength(2);
    const prefixes = result.projects.map((p) => p.prefix).sort();
    expect(prefixes).toContain('decision');
    expect(prefixes).toContain('mini');
    expect(result.actions).toEqual(['projects.create']);
  });

  test('GET /api/workspaces/:prefix/cards works for each project', async () => {
    const decisionRes = await app.request('/api/workspaces/decision/cards');
    expect(decisionRes.status).toBe(200);
    const decisionData = (await decisionRes.json()) as { name: string };
    expect(decisionData.name).toBe('decision');

    const miniRes = await app.request('/api/workspaces/mini/cards');
    expect(miniRes.status).toBe(200);
    const miniData = (await miniRes.json()) as { name: string };
    expect(miniData.name).toBe('minimal');
  });

  test('GET /api/workspaces/:prefix/tree returns project-specific tree', async () => {
    const decisionRes = await app.request('/api/workspaces/decision/tree');
    expect(decisionRes.status).toBe(200);
    const decisionTree = (await decisionRes.json()) as { key: string }[];
    expect(decisionTree.length).toBeGreaterThan(0);
    expect(decisionTree[0].key).toMatch(/^decision_/);

    const miniRes = await app.request('/api/workspaces/mini/tree');
    expect(miniRes.status).toBe(200);
    const miniTree = (await miniRes.json()) as { key: string }[];
    // minimal project may have no cards
    expect(Array.isArray(miniTree)).toBe(true);
  });

  test('returns 404 for unknown project prefix', async () => {
    const response = await app.request('/api/workspaces/nonexistent/cards');
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('nonexistent');
  });

  test('project data does not leak across prefixes', async () => {
    // Fetch a card from decision project
    const decisionCardRes = await app.request(
      '/api/workspaces/decision/cards/decision_5',
    );
    expect(decisionCardRes.status).toBe(200);

    // The same card key should not exist in the mini project
    const miniCardRes = await app.request(
      '/api/workspaces/mini/cards/decision_5',
    );
    // Card not found in this workspace — returned as 400 (bad request)
    expect([400, 404]).toContain(miniCardRes.status);
  });
});

describe('multi-project export mode routing', () => {
  let exportApp: ReturnType<typeof createApp>;
  let folder: string;

  beforeAll(async () => {
    process.argv = [];
    folder = await createTempTestFolder('decision-records', 'minimal');
    const { directory } = await localFolder(folder);

    exportApp = createApp(new MockAuthProvider(), directory, undefined, [
      'decision',
      'mini',
    ]);
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  test('routes work at concrete prefixes in export mode', async () => {
    const decisionRes = await exportApp.request(
      '/api/workspaces/decision/cards',
    );
    expect(decisionRes.status).toBe(200);
    const decisionData = (await decisionRes.json()) as { name: string };
    expect(decisionData.name).toBe('decision');

    const miniRes = await exportApp.request('/api/workspaces/mini/cards');
    expect(miniRes.status).toBe(200);
    const miniData = (await miniRes.json()) as { name: string };
    expect(miniData.name).toBe('minimal');
  });

  test('returns 404 for unknown project prefix in export mode', async () => {
    const response = await exportApp.request(
      '/api/workspaces/nonexistent/cards',
    );
    expect(response.status).toBe(404);
  });
});
