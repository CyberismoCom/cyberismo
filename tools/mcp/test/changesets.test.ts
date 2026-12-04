// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The changeset tools, and the tools, resources and prompts following the
// user's active changeset: an agent works where its user works.

import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type {
  OpenOptions,
  ProjectDirectory,
  Workspace,
} from '@cyberismo/data-handler';
import type { ActorRef } from '@cyberismo/model';
import { createMcpServer } from '../src/server.js';
import type { McpUser } from '../src/lib/resolve-project.js';
import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';
import { authenticated, TEST_USER } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

const run = promisify(execFile);

// Each test starts a changeset: a branch, a worktree and commits.
const CHANGESET_TESTS = { timeout: 30_000 };

const OTHER_USER: McpUser = {
  id: 'other-user',
  name: 'Other User',
  email: 'other@example.com',
  kind: 'user',
};

let project: BuiltProject;
let changeSetsDir: string;
let ws: Workspace;
let directory: ProjectDirectory;
const clients: Client[] = [];
let client: Client;
let alpha: string, beta: string;

// A client of a server over `server`, acting as `user`.
async function connect(
  server: ProjectDirectory,
  user: McpUser = TEST_USER,
): Promise<Client> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await createMcpServer(server).connect(authenticated(serverTransport, user));
  const connected = new Client({ name: 'test-client', version: '1.0.0' });
  await connected.connect(clientTransport);
  clients.push(connected);
  return connected;
}

beforeEach(async () => {
  process.argv = [];
  project = await buildProject({
    git: true,
    cards: [{ title: 'Alpha' }, { title: 'Beta' }],
  });
  [alpha, beta] = project.keys;
  changeSetsDir = await realpath(
    await mkdtemp(join(tmpdir(), 'cyberismo-changesets-')),
  );
  ws = await openTestWorkspace(project.path, {
    changeSets: { dir: changeSetsDir },
  });
  directory = directoryOf(ws);
  client = await connect(directory);
}, 30_000);

afterEach(async () => {
  for (const connected of clients.splice(0)) {
    await connected.close();
  }
  await directory.dispose?.();
  await project.cleanup();
  await rm(changeSetsDir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
});

type TextContent = { type: string; text: string };
const textOf = (result: Record<string, unknown>) =>
  (result.content as TextContent[])[0].text;

// Calls a tool of the project 'test' that must succeed, and returns its
// parsed JSON payload.
async function call(
  name: string,
  args: Record<string, unknown> = {},
  as: Client = client,
) {
  const result = await as.callTool({
    name,
    arguments: { projectPrefix: 'test', ...args },
  });
  expect(result.isError, textOf(result)).toBeFalsy();
  return JSON.parse(textOf(result));
}

// Calls a tool of the project 'test' that must fail, and returns its text.
async function fail(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({
    name,
    arguments: { projectPrefix: 'test', ...args },
  });
  expect(result.isError).toBe(true);
  return textOf(result);
}

const git = async (...args: string[]) =>
  (await run('git', args, { cwd: project.path })).stdout.trim();

// The content of a card, as the tools read it.
const content = async (cardKey: string, as: Client = client) =>
  (await call('get_card', { cardKey, raw: true }, as)).card.content;

describe('start_changeset', CHANGESET_TESTS, () => {
  test("starts a changeset and makes it the user's active one", async () => {
    const { changeSet } = await call('start_changeset', { title: 'Work' });
    expect(changeSet).toEqual({
      id: expect.stringMatching(/^[a-z0-9]{8}$/),
      title: 'Work',
      owner: TEST_USER.name,
      status: 'active',
      active: true,
      behind: false,
      updating: false,
      reviewProgress: { reviewed: 0, cards: 0 },
    });
    const changeSets = await directory.changeSets!('test', {
      kind: 'user',
      id: TEST_USER.id,
      name: TEST_USER.name,
    });
    expect((await changeSets!.active())?.id).toBe(changeSet.id);
    expect(await git('branch', '--list', 'cyberismo/changesets/*')).toContain(
      `cyberismo/changesets/${changeSet.id}`,
    );
  });

  test('refuses an empty title', async () => {
    expect(await fail('start_changeset', { title: ' ' })).toBe(
      'Error starting changeset: A changeset needs a title',
    );
  });

  test('refuses a connector, which always works in the project', async () => {
    const connector = await connect(directory, {
      ...OTHER_USER,
      kind: 'connector',
    });
    const result = await connector.callTool({
      name: 'start_changeset',
      arguments: { projectPrefix: 'test', title: 'Work' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(
      'Error starting changeset: A connector works in the project itself; it cannot have an active changeset',
    );
    expect(await git('branch', '--list', 'cyberismo/changesets/*')).toBe('');
  });

  test('says which projects there are for an unknown one', async () => {
    const result = await client.callTool({
      name: 'start_changeset',
      arguments: { projectPrefix: 'nope', title: 'Work' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      "Unknown project 'nope'. Available projects: test.",
    );
  });
});

describe('get_changeset', CHANGESET_TESTS, () => {
  test('says there is none when the user works in the project', async () => {
    expect(await call('get_changeset')).toEqual({
      success: true,
      changeSet: null,
    });
  });

  test('shows the active changeset and what it changes, card by card', async () => {
    const { changeSet } = await call('start_changeset', { title: 'Work' });
    await call('edit_card_content', { cardKey: alpha, content: 'Changed' });
    await call('edit_card_metadata', {
      cardKey: beta,
      field: 'title',
      value: 'Beta renamed',
    });

    const shown = await call('get_changeset');
    expect(shown.changeSet).toMatchObject({
      id: changeSet.id,
      title: 'Work',
      active: true,
      reviewProgress: { reviewed: 0, cards: 2 },
    });
    expect(shown.changes).toMatchObject({
      counts: { cards: 2, modified: 2, notReviewed: 2, configuration: 0 },
      settingsChanged: false,
      resources: [],
    });
    expect(shown.changes.cards).toEqual(
      expect.arrayContaining([
        {
          key: alpha,
          title: 'Alpha',
          kind: 'modified',
          fields: [],
          contentChanged: true,
          changes: ['Edit content'],
          review: 'not-reviewed',
          stateChangedInProject: false,
        },
        expect.objectContaining({
          key: beta,
          title: 'Beta renamed',
          kind: 'modified',
          fields: ['title'],
          contentChanged: false,
        }),
      ]),
    );
  });

  test('shows a changeset by its id, also one the user does not work in', async () => {
    const { changeSet } = await call('start_changeset', { title: 'Work' });
    await call('edit_card_content', { cardKey: alpha, content: 'Changed' });
    const other = await connect(directory, OTHER_USER);
    const shown = await call('get_changeset', { id: changeSet.id }, other);
    expect(shown.changeSet).toMatchObject({
      id: changeSet.id,
      owner: TEST_USER.name,
      active: false,
    });
    expect(shown.changes.cards).toEqual([
      expect.objectContaining({
        key: alpha,
        contentChanged: true,
        changes: ['Edit content'],
      }),
    ]);
  });

  test('refuses an unknown id', async () => {
    expect(await fail('get_changeset', { id: 'zzzzzzzz' })).toBe(
      "Error reading changeset: Changeset 'zzzzzzzz' not found",
    );
  });

  test('refuses a project that cannot have changesets', async () => {
    const plain = await buildProject({ cards: [{ title: 'Alpha' }] });
    try {
      const noGit = await openTestWorkspace(plain.path, {
        changeSets: { dir: changeSetsDir },
      });
      const result = await (
        await connect(directoryOf(noGit))
      ).callTool({
        name: 'get_changeset',
        arguments: { projectPrefix: 'test' },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(
        "Error reading changeset: Project 'test' cannot have changesets",
      );
    } finally {
      await plain.cleanup();
    }
  });
});

describe('the active changeset', CHANGESET_TESTS, () => {
  test('takes the writes of the tools, and the project keeps its own', async () => {
    const head = await git('rev-parse', 'HEAD');
    const before = (await ws.cards.details(alpha)).content;
    const { changeSet } = await call('start_changeset', { title: 'Work' });
    await call('edit_card_content', {
      cardKey: alpha,
      content: 'In changeset',
    });

    // The project is as it was; reads of the tools see the changeset.
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect((await ws.cards.details(alpha)).content).toBe(before);
    expect(await content(alpha)).toBe('In changeset');

    // The write is a commit on the changeset's branch, as the user with the
    // client as agent.
    expect(
      await git(
        'log',
        '-1',
        '--format=%an <%ae> %(trailers:only,unfold)',
        `cyberismo/changesets/${changeSet.id}`,
      ),
    ).toBe(
      `${TEST_USER.name} <${TEST_USER.email}> Cyberismo-Agent: test-client`,
    );
  });

  test("is the user's only: another user still writes to the project", async () => {
    await call('start_changeset', { title: 'Work' });
    const other = await connect(directory, OTHER_USER);
    const before = await content(beta);
    await call('edit_card_content', { cardKey: beta, content: 'Mine' }, other);
    expect((await ws.cards.details(beta)).content).toBe('Mine');
    expect(await content(beta, other)).toBe('Mine');
    expect(await content(beta)).toBe(before);
  });

  test('is named by list_projects', async () => {
    expect((await call('list_projects')).projects).toEqual([
      { prefix: 'test', name: 'test' },
    ]);
    expect((await call('list_projects')).note).toBeUndefined();

    const { changeSet } = await call('start_changeset', { title: 'Work' });
    const listed = await call('list_projects');
    expect(listed.projects).toEqual([
      {
        prefix: 'test',
        name: 'test',
        activeChangeSet: { id: changeSet.id, title: 'Work' },
      },
    ]);
    expect(listed.note).toContain('your reads and writes go to that changeset');

    const other = await connect(directory, OTHER_USER);
    expect((await call('list_projects', {}, other)).projects).toEqual([
      { prefix: 'test', name: 'test' },
    ]);
  });

  test('does not hide the project when it cannot be read', async () => {
    await call('start_changeset', { title: 'Work' });
    await writeFile(
      join(project.path, '.git', 'cyberismo', 'projects', '%2F', 'active.json'),
      '{',
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const listed = await call('list_projects');
      expect(listed.projects).toEqual([{ prefix: 'test', name: 'test' }]);
      expect(logged).toHaveBeenCalledWith(
        "Could not read the active changeset in project 'test':",
        expect.any(Error),
      );
    } finally {
      logged.mockRestore();
    }
  });

  test('is read by the resources', async () => {
    await call('start_changeset', { title: 'Work' });
    await call('edit_card_metadata', {
      cardKey: alpha,
      field: 'title',
      value: 'Alpha renamed',
    });
    const { contents } = await client.readResource({
      uri: 'cyberismo:///projects/test/cards',
    });
    expect((contents[0] as { text: string }).text).toContain('Alpha renamed');
    expect((await ws.cards.details(alpha)).metadata?.title).toBe('Alpha');
  });
});

describe('without changesets in the directory', CHANGESET_TESTS, () => {
  test('has no changeset tools and lists projects as they are', async () => {
    const plain = {
      list: () => directory.list(),
      open: (...args: Parameters<ProjectDirectory['open']>) =>
        directory.open(...args),
    } as ProjectDirectory;
    const withoutChangeSets = await connect(plain);
    const { tools } = await withoutChangeSets.listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('list_projects');
    expect(names).not.toContain('start_changeset');
    expect(names).not.toContain('get_changeset');
    expect(
      (await call('list_projects', {}, withoutChangeSets)).projects,
    ).toEqual([{ prefix: 'test', name: 'test' }]);
  });
});

describe('prompts', CHANGESET_TESTS, () => {
  test("are read from the user's active changeset", async () => {
    const opened: (OpenOptions | undefined)[] = [];
    const stub = {
      list: () => directory.list(),
      open: async (
        _prefix: string,
        _actor: ActorRef,
        _identity?: unknown,
        options?: OpenOptions,
      ) => {
        opened.push(options);
        return {
          resources: {
            skills: async () => [],
            skill: async () => ({ status: 'not-found' }),
          },
        } as unknown as Workspace;
      },
    } as ProjectDirectory;
    const prompted = await connect(stub);
    await prompted.listPrompts();
    await prompted.getPrompt({ name: 'test/skills/any' });
    expect(opened).toEqual([{ target: 'active' }, { target: 'active' }]);
  });
});
