// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { rebuild } from '../../../src/api/changesets/rebuild.js';
import { localFolder } from '../../../src/api/directory/local-folder.js';
import { ChangeSetStore } from '../../../src/infra/changesets/store.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { ChangeSetUnrecordedError } from '../../../src/shared/exceptions/index.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import { folders } from '../directory/folder.js';

const folder = folders();

const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;
const identity = { name: 'Ann', email: 'ann@example.com' };

const PROJECT = {
  workflows: [{ name: 'flow' }],
  cardTypes: [{ name: 'page' }],
  cards: [{ title: 'A' }],
};

const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)('git', args, { cwd }).then(({ stdout }) => stdout);

const commit = (cwd: string, ...args: string[]) =>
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

const removals: string[] = [];
afterEach(async () => {
  for (const path of removals.splice(0)) {
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function worktreeFolder(): Promise<string> {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), 'cyberismo-changesets-')),
  );
  removals.push(dir);
  return dir;
}

describe('changeset worktrees', { timeout: 60_000 }, () => {
  describe('of a project at the root of its repository', () => {
    it('checks out every file, leaving the repository settings alone', async () => {
      const { root, keys } = await folder({
        prefix: 'demo',
        git: true,
        ...PROJECT,
      });
      const project = join(root, 'demo');
      const config = await readFile(join(project, '.git', 'config'), 'utf-8');
      const { directory } = await localFolder(root, {
        changeSets: { dir: await worktreeFolder() },
      });
      const changeSets = (await directory.changeSets!('demo', ann))!;
      const { id } = await changeSets.start('Plain');

      const ws = await directory.open('demo', ann, identity, { target: id });

      expect(
        (await git(ws.path, 'ls-files')).split('\n').filter(Boolean),
      ).toEqual((await git(project, 'ls-files')).split('\n').filter(Boolean));
      expect(await git(ws.path, 'rev-parse', '--show-prefix')).toBe('\n');
      expect(await readFile(join(project, '.git', 'config'), 'utf-8')).toBe(
        config,
      );
      await expect(git(ws.path, 'sparse-checkout', 'list')).rejects.toThrow();
      expect((await ws.cards.details(keys.demo[0])).metadata?.title).toBe('A');
    });
  });

  // A repository holding two projects, 'one' and 'two', in subfolders
  describe('of a project in a repository of several projects', () => {
    async function twoProjects() {
      const { root, keys } = await folder(
        { prefix: 'one', ...PROJECT },
        { prefix: 'two', ...PROJECT },
      );
      await writeFile(join(root, 'README.md'), 'Two projects\n');
      await git(root, 'init', '--initial-branch=main');
      await git(root, 'add', '.');
      await commit(root, '-m', 'Two projects');
      const { directory } = await localFolder(root, {
        changeSets: { dir: await worktreeFolder() },
      });
      return {
        root,
        keys,
        directory,
        ones: (await directory.changeSets!('one', ann, identity))!,
        twos: (await directory.changeSets!('two', ann, identity))!,
      };
    }

    it("keeps each project's changesets to itself", async () => {
      const { ones, twos } = await twoProjects();

      const info = await ones.start('Only one', { activate: true });

      expect(await twos.list({ includeClosed: true })).toEqual([]);
      expect(await twos.active()).toBeUndefined();
      expect((await ones.active())?.id).toBe(info.id);
      await expect(twos.get(info.id)).rejects.toThrow('not found');
    });

    it('checks out only its project', async () => {
      const { root, keys, directory, ones } = await twoProjects();
      const { id } = await ones.start('Sparse');

      const ws = await directory.open('one', ann, identity, { target: id });

      const worktree = dirname(ws.path);
      expect(ws.path).toBe(join(worktree, 'one'));
      expect(existsSync(join(ws.path, 'cardRoot'))).toBe(true);
      expect(existsSync(join(worktree, 'two'))).toBe(false);
      expect(await git(ws.path, 'status', '--porcelain')).toBe('');
      // The main worktree keeps every project
      expect(existsSync(join(root, 'two', 'cardRoot'))).toBe(true);
      expect(await git(root, 'config', 'extensions.worktreeConfig')).toBe(
        'true\n',
      );
      expect((await ws.cards.details(keys.one[0])).metadata?.title).toBe('A');

      // Writes commit the project's files alone
      await ws.cards.edit(keys.one[0], 'Edited');
      const files = (
        await git(ws.path, 'show', '--name-only', '--format=', 'HEAD')
      )
        .split('\n')
        .filter(Boolean);
      expect(files).toContain(`one/cardRoot/${keys.one[0]}/index.adoc`);
      expect(files.every((file) => file.startsWith('one/'))).toBe(true);
    });

    it('refuses to rebuild a changeset with a commit outside its project', async () => {
      const { keys, directory, ones } = await twoProjects();
      const info = await ones.start('Outside');
      const ws = await directory.open('one', ann, identity, {
        target: info.id,
      });
      await ws.cards.edit(keys.one[0], 'Edited');
      const history = new GitHistory(ws.path);
      const journal = (await ChangeSetStore.forProject(ws.path))!.journal(
        info.id,
      );
      const step = (await journal.step(await history.headCommit()))!;
      // The recorded commit is changed to take in a file outside the
      // project, and filed again under its new SHA
      const worktree = dirname(ws.path);
      await writeFile(join(worktree, 'README.md'), 'Changed\n');
      await git(worktree, 'add', 'README.md');
      await commit(worktree, '--amend', '--no-edit');
      const amended = await history.headCommit();
      await writeFile(
        join(journal.dir, 'steps', `${amended}.json`),
        JSON.stringify({ ...step, commit: amended }),
      );

      const rebuilt = rebuild(checkoutOf(ws), {
        base: info.base,
        onto: info.base,
        mode: 'update',
        actor: ann,
      });

      await expect(rebuilt).rejects.toThrow(ChangeSetUnrecordedError);
      await expect(rebuilt).rejects.toMatchObject({
        details: { dirty: false, commits: [amended] },
      });
    });
  });
});
