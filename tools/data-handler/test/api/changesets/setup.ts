// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type { Step } from '@cyberismo/model';
import type { ChangeSets } from '../../../src/api/changesets/change-sets.js';
import {
  localFolder,
  type LocalFolderOptions,
} from '../../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../../src/api/directory/project-directory.js';
import type { Workspace } from '../../../src/api/workspace.js';
import { ChangeSetStore } from '../../../src/infra/changesets/store.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';
import type { ProjectSpec } from '../../helpers/project-builder.js';
import { buildFolder } from '../directory/folder.js';

/**
 * What the tests of changesets share: actors, git, folders, and projects
 * with a changeset.
 */

export const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;
export const annsAgent = { ...ann, agent: { name: 'Helper' } } as const;
export const bob = { kind: 'user', id: 'bob', name: 'Bob' } as const;
export const sync = { kind: 'connector', id: 'sync', name: 'Sync' } as const;
export const identity = { name: 'Ann', email: 'ann@example.com' };

/** Runs git in `cwd`, and gives what it printed. */
export const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)('git', args, { cwd }).then(({ stdout }) => stdout);

/** Runs 'git commit' in `cwd` with `args`, as 'Test', without signing. */
export const commit = (cwd: string, ...args: string[]) =>
  git(
    cwd,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    ...args,
  );

/** Commits every change in the repository of `cwd`, as 'Test'. */
export async function commitAll(cwd: string, message: string) {
  await git(cwd, 'add', '-A');
  await commit(cwd, '--quiet', '-m', message);
}

const removals: string[] = [];

/** A new empty folder, without symbolic links in its path. */
export async function tempDir(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), name)));
  removals.push(dir);
  return dir;
}

/** Removes the folders that tempDir made. Call after each test. */
export async function removeTempDirs() {
  for (const path of removals.splice(0)) {
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** A folder of projects, removed by removeTempDirs. */
async function projectFolder(...specs: (ProjectSpec & { prefix: string })[]) {
  const root = await mkdtemp(join(tmpdir(), 'cyberismo-folder-'));
  removals.push(root);
  return { root, keys: await buildFolder(root, ...specs) };
}

/** A project 'demo' in its own repository, with Ann's changeset 'Work'. */
export interface Demo {
  root: string;
  /** Folder of the changeset worktrees. */
  dir: string;
  project: string;
  directory: ProjectDirectory;
  /** Ann's changesets. */
  changeSets: ChangeSets;
  /** Bob's changesets. */
  bobs: ChangeSets;
  /** The project, as Ann. */
  main: Workspace;
  /** The changeset 'Work', as Ann's agent. */
  cs: Workspace;
  id: string;
  base: string;
  /** The first four cards of the project, as A, B, C and D. */
  keys: { A: string; B: string; C: string; D: string };
  store: ChangeSetStore;
  /** Makes writes in the project and commits them as 'Test'. */
  inProject(fn: (main: Workspace) => Promise<unknown>): Promise<string>;
  /** The changeset's steps, oldest first. */
  steps(): Promise<Step[]>;
}

/**
 * Builds the project 'demo' from `spec` in its own repository, and starts
 * Ann's changeset 'Work' on it.
 * @param spec The project; its first four cards are A, B, C and D.
 * @param options How the folder is opened.
 */
export async function demo(
  spec: ProjectSpec,
  options: LocalFolderOptions = {},
): Promise<Demo> {
  const { root, keys } = await projectFolder({
    prefix: 'demo',
    git: true,
    ...spec,
  });
  const dir = await tempDir('cyberismo-changesets-');
  const { directory } = await localFolder(root, {
    ...options,
    changeSets: { dir, ...(options.changeSets || {}) },
  });
  const project = join(root, 'demo');
  const changeSets = (await directory.changeSets!('demo', ann, identity))!;
  const { id, base } = await changeSets.start('Work');
  const main = await directory.open('demo', ann, identity);
  const cs = await directory.open('demo', annsAgent, identity, { target: id });
  const [A, B, C, D] = keys.demo;
  const store = (await ChangeSetStore.forProject(project))!;
  const history = new GitHistory(cs.path);
  return {
    root,
    dir,
    project,
    directory,
    changeSets,
    bobs: (await directory.changeSets!('demo', bob))!,
    main,
    cs,
    id,
    base,
    keys: { A, B, C, D },
    store,
    inProject: async (fn) => {
      await fn(main);
      await commitAll(project, 'Project change');
      return new GitHistory(project).headCommit();
    },
    steps: async () => {
      const { base } = await changeSets.get(id);
      const list: Step[] = [];
      for (const sha of await history.commits(
        base,
        `cyberismo/changesets/${id}`,
      )) {
        list.push((await store.journal(id).step(sha))!);
      }
      return list;
    },
  };
}

/**
 * Puts the worktree of the changeset of `demo` on the schema before this
 * version's, with a step that an older version recorded there: content
 * 'Old' for card `key`. A checkout of the changeset cannot be opened then.
 * @returns the project settings file in the worktree.
 */
export async function stepOnOlderSchema(
  { project, id, store }: Demo,
  key: string,
): Promise<string> {
  const { base } = (await store.record(id))!;
  const worktree = (await new GitRepository(project).listWorktrees())[1].path;
  const config = join(worktree, '.cards', 'local', 'cardsConfig.json');
  const settings = JSON.parse(await readFile(config, 'utf-8'));
  await writeFile(
    config,
    JSON.stringify({ ...settings, schemaVersion: SCHEMA_VERSION - 1 }),
  );
  await writeFile(join(worktree, 'cardRoot', key, 'index.adoc'), 'Old\n');
  await commitAll(worktree, `Edit content of ${key}`);
  const commit = await new GitHistory(worktree).headCommit();
  await store.journal(id).prepare({
    v: 1,
    id: 'old-step',
    parent: base,
    actor: ann,
    at: new Date().toISOString(),
    timeZone: 'UTC',
    message: `Edit content of ${key}`,
    schemaVersion: SCHEMA_VERSION - 1,
    ops: [
      {
        v: 1,
        id: 'old-op',
        kind: 'cards.edit',
        args: [key, 'Old\n'],
        cards: [key],
        reads: [`card:${key}:exists`, `card:${key}:state`],
        writes: [`card:${key}:content`],
        creates: [],
        keyTape: [],
        observed: { updated: [key], removed: [] },
      },
    ],
  });
  await store.journal(id).commit(commit);
  return config;
}

/**
 * A repository holding two projects built from `spec`, 'one' and 'two', in
 * subfolders, with Ann's changesets of each.
 */
export async function twoProjects(spec: ProjectSpec) {
  const { root, keys } = await projectFolder(
    { prefix: 'one', ...spec },
    { prefix: 'two', ...spec },
  );
  await writeFile(join(root, 'README.md'), 'Two projects\n');
  await git(root, 'init', '--initial-branch=main');
  await git(root, 'add', '.');
  await commit(root, '-m', 'Two projects');
  const { directory } = await localFolder(root, {
    changeSets: { dir: await tempDir('cyberismo-changesets-') },
  });
  return {
    root,
    keys,
    directory,
    ones: (await directory.changeSets!('one', ann, identity))!,
    twos: (await directory.changeSets!('two', ann, identity))!,
  };
}
