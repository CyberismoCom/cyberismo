// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, test, describe, beforeEach, afterEach, vi } from 'vitest';
import { roleApp, setPolicy } from './helpers/policy.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import type { AccessPolicy } from '../src/auth/policy.js';
import { createTempTestData, cleanupTempTestData } from './test-utils.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  localFolder,
  PERMIT_ALL,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import type { ProjectList } from '@cyberismo/model';
import { logToStream } from '@cyberismo/node-common/log';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

type ProjectsResponse = ProjectList;

describe('GET /api/projects', () => {
  let app: ReturnType<typeof roleApp>;
  let tempTestDataPath: string;

  const listAs = async (target: ReturnType<typeof roleApp>, role: string) =>
    (await (
      await target.request('/api/projects', {
        headers: { cookie: `${MOCK_ROLE_COOKIE}=${role}` },
      })
    ).json()) as ProjectsResponse;

  // An app serving the test project's folder as its multi-project root.
  const multiProjectApp = async (policy?: AccessPolicy) =>
    roleApp(
      new MockAuthProvider(),
      directoryOf(await openTestWorkspace(tempTestDataPath)),
      undefined,
      undefined,
      tempTestDataPath,
      policy,
    );

  beforeEach(async () => {
    tempTestDataPath = await createTempTestData('decision-records');
    const ws = await openTestWorkspace(tempTestDataPath);
    app = roleApp(new MockAuthProvider(), directoryOf(ws));
  });

  afterEach(async () => {
    setPolicy({ readOnly: false, projects: {} });
    await cleanupTempTestData(tempTestDataPath);
  });

  test('returns a list of projects', async () => {
    const response = await app.request('/api/projects');

    expect(response.status).toBe(200);

    const result = (await response.json()) as ProjectsResponse;
    expect(result.projects).toBeInstanceOf(Array);
    expect(result.projects.length).toBe(1);
    expect(result.projects[0]).toHaveProperty('prefix', 'decision');
    expect(result.projects[0]).toHaveProperty('name');
  });

  test("gives each project's actions by role", async () => {
    const actions = async (role: string) =>
      (await listAs(app, role)).projects.map((p) => [p.prefix, p.actions]);
    expect(await actions('reader')).toEqual([['decision', ['project.read']]]);
    expect(await actions('editor')).toEqual([
      ['decision', ['project.read', 'cards.write']],
    ]);
    expect(await actions('admin')).toEqual([
      ['decision', ['project.read', 'cards.write', 'configuration.write']],
    ]);
  });

  test('a frozen project leaves an editor reading and an admin everything', async () => {
    setPolicy({ readOnly: false, projects: { decision: { readOnly: true } } });
    expect((await listAs(app, 'editor')).projects[0].actions).toEqual([
      'project.read',
    ]);
    expect((await listAs(app, 'admin')).projects[0].actions).toEqual([
      'project.read',
      'cards.write',
      'configuration.write',
    ]);
  });

  test('gives the actions outside any project only in multi-project mode', async () => {
    const appWithRoot = await multiProjectApp();
    expect((await listAs(appWithRoot, 'reader')).actions).toEqual([]);
    expect((await listAs(appWithRoot, 'editor')).actions).toEqual([
      'projects.create',
    ]);
    expect((await listAs(appWithRoot, 'admin')).actions).toEqual([
      'projects.create',
    ]);
    expect((await listAs(app, 'admin')).actions).toEqual([]);
  });

  test('says whether the server is in multi-project mode, to every role', async () => {
    const appWithRoot = await multiProjectApp();
    setPolicy({ readOnly: true, projects: {} });
    for (const role of ['reader', 'editor', 'admin']) {
      expect((await listAs(appWithRoot, role)).multiProject).toBe(true);
      expect((await listAs(app, role)).multiProject).toBe(false);
    }
  });

  test("reports a host's policy as it answers", async () => {
    // No role grants this: changing the configuration but not the cards.
    const custom = await multiProjectApp({
      project: () => (request) => request.action !== 'cards.write',
      directory: () => (request) => request.action === 'projects.create',
    });
    const result = await listAs(custom, 'reader');
    expect(result.projects.map((p) => [p.prefix, p.actions])).toEqual([
      ['decision', ['project.read', 'configuration.write']],
    ]);
    expect(result.actions).toEqual(['projects.create']);
  });

  test('leaves out a project the user may write but not read', async () => {
    const ws = await openTestWorkspace(tempTestDataPath);
    const policy: AccessPolicy = {
      project: () => (request) => request.action === 'configuration.write',
      directory: () => () => false,
    };
    const custom = roleApp(
      new MockAuthProvider(),
      directoryOf(ws),
      undefined,
      undefined,
      undefined,
      policy,
    );
    expect((await listAs(custom, 'admin')).projects).toEqual([]);
  });

  test('returns empty array when no projects', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'cyberismo-test-'));
    const { directory } = await localFolder(empty);
    const emptyApp = roleApp(new MockAuthProvider(), directory);

    const response = await emptyApp.request('/api/projects');

    expect(response.status).toBe(200);

    const result = (await response.json()) as ProjectsResponse;
    expect(result.projects).toBeInstanceOf(Array);
    expect(result.projects.length).toBe(0);
    expect(result.actions).toEqual([]);
    await rm(empty, { recursive: true, force: true });
  });
});

describe('POST /api/projects', () => {
  let tempDir: string;
  let registry: ProjectDirectory;

  beforeEach(async () => {
    tempDir = await createTempTestData('decision-records');
    // The project's folder, which multiRoot names below.
    ({ directory: registry } = await localFolder(dirname(tempDir)));
  });

  afterEach(async () => {
    await cleanupTempTestData(tempDir);
  });

  test('returns 403 in single-project mode', async () => {
    const app = roleApp(new MockAuthProvider(), registry);

    const response = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', prefix: 'test' }),
    });

    expect(response.status).toBe(403);
    const result = (await response.json()) as { error: string; code: string };
    expect(result.error).toContain('single-project mode');
    expect(result.code).toBe('permission-denied');
  });

  test('returns 409 for duplicate prefix', async () => {
    const multiRoot = join(tempDir, '..');
    const app = roleApp(
      new MockAuthProvider(),
      registry,
      undefined,
      undefined,
      multiRoot,
    );

    const response = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Decision', prefix: 'decision' }),
    });

    expect(response.status).toBe(409);
    const result = (await response.json()) as { error: string; code: string };
    expect(result.error).toContain('already exists');
    expect(result.code).toBe('conflict');
  });

  test('creates a new project successfully', async () => {
    const multiRoot = join(tempDir, '..');
    const app = roleApp(
      new MockAuthProvider(),
      registry,
      undefined,
      undefined,
      multiRoot,
    );

    const records: Record<string, unknown>[] = [];
    logToStream({
      stream: { write: (line) => records.push(JSON.parse(line)) },
      level: 'trace',
    });
    const response = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'New Project',
        prefix: 'newproj',
        category: 'Test',
        description: 'A test project',
      }),
    });
    logToStream({ stream: { write: () => {} } });

    expect(response.status).toBe(201);
    // What creating it logged carries the new project.
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record).toMatchObject({ project: 'newproj' });
    }
    const result = (await response.json()) as {
      prefix: string;
      name: string;
      category?: string;
    };
    expect(result.prefix).toBe('newproj');
    expect(result.name).toBe('New Project');
    expect(result.category).toBe('Test');
    expect(
      (await registry.list(() => PERMIT_ALL)).map((p) => p.prefix),
    ).toContain('newproj');

    // Cleanup created project
    await rm(join(multiRoot, 'newproj'), { recursive: true, force: true });
  });

  test('validates required fields', async () => {
    const multiRoot = join(tempDir, '..');
    const app = roleApp(
      new MockAuthProvider(),
      registry,
      undefined,
      undefined,
      multiRoot,
    );

    const response = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Missing Prefix' }),
    });

    expect(response.status).toBe(400);
  });
});

describe('POST /api/projects/clone', () => {
  let tempDir: string;
  let registry: ProjectDirectory;

  beforeEach(async () => {
    tempDir = await createTempTestData('decision-records');
    // The project's folder, which multiRoot names below.
    ({ directory: registry } = await localFolder(dirname(tempDir)));
  });

  afterEach(async () => {
    await cleanupTempTestData(tempDir);
  });

  test('returns 403 in single-project mode', async () => {
    const app = roleApp(new MockAuthProvider(), registry);

    const response = await app.request('/api/projects/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/repo.git' }),
    });

    expect(response.status).toBe(403);
    const result = (await response.json()) as { error: string; code: string };
    expect(result.error).toContain('single-project mode');
    expect(result.code).toBe('permission-denied');
  });

  test('answers 409 with the skipped prefixes and folders when it adds no project', async () => {
    const warnings = [
      {
        code: 'invalid-project-folder' as const,
        message: "Skipped the folder 'repo/bad': Invalid project configuration",
        details: { path: 'repo/bad' },
      },
    ];
    vi.spyOn(registry, 'clone').mockResolvedValueOnce({
      projects: [],
      skippedDuplicates: ['decision'],
      warnings,
    });
    const app = roleApp(
      new MockAuthProvider(),
      registry,
      undefined,
      undefined,
      join(tempDir, '..'),
    );

    const response = await app.request('/api/projects/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/example/repo.git' }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'conflict',
      details: { skippedDuplicates: ['decision'], warnings },
    });
  });

  test('validates url is required', async () => {
    const multiRoot = join(tempDir, '..');
    const app = roleApp(
      new MockAuthProvider(),
      registry,
      undefined,
      undefined,
      multiRoot,
    );

    const response = await app.request('/api/projects/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(response.status).toBe(400);
  });
});
