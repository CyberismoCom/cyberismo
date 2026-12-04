// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';

import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';

/** A git client with a test identity, so tests need no global git config. */
function testGit(dir: string) {
  return simpleGit(dir, {
    config: ['user.name=Test', 'user.email=test@test.com'],
  });
}

/** Write a file, creating its folders. */
async function put(root: string, path: string, content: string) {
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFile(join(root, path), content);
}

/** Remove a temporary folder; git may still be tidying it in the background. */
function removeFolder(path: string) {
  return rm(path, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

describe('GitRepository', { timeout: 30_000 }, () => {
  let dir: string;
  let worktrees: string;
  let repo: GitRepository;
  let base: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'git-repository-test-'));
    // Worktrees live outside the repository, as changeset checkouts do
    worktrees = await realpath(
      await mkdtemp(join(tmpdir(), 'git-repository-worktrees-')),
    );
    await put(dir, 'cardRoot/base.txt', 'base');
    await put(dir, '.cards/local/cardsConfig.json', '{"name": "test"}');
    await new GitManager(dir).initialize();
    repo = new GitRepository(dir);
    base = await new GitHistory(dir).headCommit();
  });

  afterEach(async () => {
    await removeFolder(worktrees);
    await removeFolder(dir);
  });

  describe('pathInRepo() and commonDir()', () => {
    it('locates the project inside its repository', async () => {
      expect(await repo.pathInRepo()).toBe('');

      const nested = join(dir, 'projects', 'one');
      await mkdir(join(nested, 'cardRoot'), { recursive: true });
      expect(await new GitRepository(nested).pathInRepo()).toBe('projects/one');
    });

    it('gives the same git folder for every worktree', async () => {
      const worktree = join(worktrees, 'one');
      await repo.addWorktree(worktree, 'changesets/one', base);

      const common = await repo.commonDir();
      expect(common).toBe(await realpath(join(dir, '.git')));
      expect(await new GitRepository(worktree).commonDir()).toBe(common);
    });
  });

  describe('isIgnored()', () => {
    it('is false for a project the repository tracks', async () => {
      expect(await repo.isIgnored()).toBe(false);
    });

    it('is true for a project the repository ignores', async () => {
      await put(dir, '.gitignore', 'projects/\n');
      const nested = join(dir, 'projects', 'one');
      await mkdir(join(nested, 'cardRoot'), { recursive: true });
      expect(await new GitRepository(nested).isIgnored()).toBe(true);
    });
  });

  describe('worktrees', () => {
    it('isolates work on a branch in a worktree', async () => {
      const worktree = join(worktrees, 'one');
      await repo.addWorktree(worktree, 'changesets/one', base);
      expect(await repo.listWorktrees()).toEqual([
        {
          path: await realpath(dir),
          head: base,
          branch: expect.any(String),
        },
        { path: worktree, head: base, branch: 'changesets/one' },
      ]);

      await put(worktree, 'cardRoot/card.txt', 'in worktree');
      const head = await new GitManager(worktree).commit('Worktree edit');

      const history = new GitHistory(dir);
      expect(await history.headCommit()).toBe(base);
      expect(await history.resolveRef('changesets/one')).toBe(head);
      expect(existsSync(join(dir, 'cardRoot', 'card.txt'))).toBe(false);

      await repo.removeWorktree(worktree);
      expect(existsSync(worktree)).toBe(false);
      expect(await history.resolveRef('changesets/one')).toBe(head);
      await repo.deleteBranch('changesets/one', true);
      expect((await repo.listWorktrees()).length).toBe(1);
      await expect(history.resolveRef('changesets/one')).rejects.toThrow();
    });

    it('checks out a branch that exists already', async () => {
      await testGit(dir).raw(['branch', 'existing', base]);
      const worktree = join(worktrees, 'existing');
      await repo.addWorktree(worktree, 'existing');

      expect((await repo.listWorktrees())[1]).toEqual({
        path: worktree,
        head: base,
        branch: 'existing',
      });
    });

    it('does not replace a branch that exists already', async () => {
      await testGit(dir).raw(['branch', 'existing', base]);
      await expect(
        repo.addWorktree(join(worktrees, 'again'), 'existing', base),
      ).rejects.toThrow();
    });

    it('keeps a worktree with uncommitted changes unless forced', async () => {
      const worktree = join(worktrees, 'dirty');
      await repo.addWorktree(worktree, 'changesets/dirty', base);
      await put(worktree, 'cardRoot/base.txt', 'uncommitted');

      await expect(repo.removeWorktree(worktree)).rejects.toThrow();
      expect(existsSync(worktree)).toBe(true);
      await repo.removeWorktree(worktree, true);
      expect(existsSync(worktree)).toBe(false);
    });

    it('forgets worktrees whose folders are gone', async () => {
      const worktree = join(worktrees, 'gone');
      await repo.addWorktree(worktree, 'changesets/gone', base);
      await removeFolder(worktree);
      await repo.pruneWorktrees();

      expect(
        (await repo.listWorktrees()).map((item) => item.branch),
      ).not.toContain('changesets/gone');
      // The branch is kept
      await new GitHistory(dir).resolveRef('changesets/gone');
    });

    it('checks out only the project of a repository that holds more', async () => {
      const outer = await mkdtemp(join(tmpdir(), 'git-repository-outer-'));
      try {
        const project = join(outer, 'projects', 'one');
        await put(outer, 'README.md', 'repository');
        await put(outer, 'projects/two/cardRoot/other.txt', 'other');
        await put(project, 'cardRoot/base.txt', 'base');
        await put(project, '.cards/local/cardsConfig.json', '{}');
        await new GitManager(outer).initialize();
        const nested = new GitRepository(project);
        const start = await new GitHistory(project).headCommit();

        const worktree = join(worktrees, 'sparse');
        await nested.addWorktree(
          worktree,
          'changesets/sparse',
          start,
          await nested.pathInRepo(),
        );

        expect(
          existsSync(join(worktree, 'projects/one/cardRoot/base.txt')),
        ).toBe(true);
        expect(existsSync(join(worktree, 'projects/two'))).toBe(false);
        // The main checkout keeps every file
        expect(existsSync(join(outer, 'projects/two/cardRoot/other.txt'))).toBe(
          true,
        );
        expect(
          (
            await testGit(outer)
              .raw(['sparse-checkout', 'list'])
              .catch(() => '')
          ).trim(),
        ).toBe('');

        // The project in the worktree commits like any other
        const inWorktree = join(worktree, 'projects', 'one');
        await put(inWorktree, 'cardRoot/card.txt', 'card');
        const head = await new GitManager(inWorktree).commit('Edit');
        expect(
          (await new GitHistory(project).changedFiles(start, head!)).map(
            (file) => file.path,
          ),
        ).toEqual(['cardRoot/card.txt']);

        await nested.removeWorktree(worktree);
      } finally {
        await removeFolder(outer);
      }
    });
  });

  describe('deleteBranch()', () => {
    it('refuses to delete an unmerged branch unless forced', async () => {
      const worktree = join(worktrees, 'unmerged');
      await repo.addWorktree(worktree, 'changesets/unmerged', base);
      await put(worktree, 'cardRoot/card.txt', 'card');
      await new GitManager(worktree).commit('Edit');
      await repo.removeWorktree(worktree);

      await expect(repo.deleteBranch('changesets/unmerged')).rejects.toThrow();
      await repo.deleteBranch('changesets/unmerged', true);
      await expect(
        new GitHistory(dir).resolveRef('changesets/unmerged'),
      ).rejects.toThrow();
    });
  });

  describe('refs', () => {
    it('creates, moves, lists and deletes refs', async () => {
      await put(dir, 'cardRoot/next.txt', 'next');
      const next = (await new GitManager(dir).commit('Next'))!;
      const ref = 'refs/cyberismo/archive/one';

      await repo.updateRef(ref, base);
      await repo.updateRef('refs/cyberismo/archive/two', next);
      await repo.updateRef('refs/cyberismo/other', next);
      expect(await repo.listRefs('refs/cyberismo/archive/')).toEqual([
        { ref, oid: base },
        { ref: 'refs/cyberismo/archive/two', oid: next },
      ]);

      await repo.updateRef(ref, next);
      expect(await new GitHistory(dir).resolveRef(ref)).toBe(next);

      await repo.deleteRef(ref);
      expect(await repo.listRefs('refs/cyberismo/archive/')).toEqual([
        { ref: 'refs/cyberismo/archive/two', oid: next },
      ]);
      // Deleting it again does nothing
      await repo.deleteRef(ref);
    });

    it('moves or deletes a ref only from where the caller expects', async () => {
      await put(dir, 'cardRoot/next.txt', 'next');
      const next = (await new GitManager(dir).commit('Next'))!;
      const ref = 'refs/cyberismo/guarded';

      await repo.updateRef(ref, base, '');
      await expect(repo.updateRef(ref, next, '')).rejects.toThrow();
      await expect(repo.updateRef(ref, next, next)).rejects.toThrow();
      await repo.updateRef(ref, next, base);
      await expect(repo.deleteRef(ref, base)).rejects.toThrow();
      expect(await new GitHistory(dir).resolveRef(ref)).toBe(next);
      await repo.deleteRef(ref, next);
      expect(await repo.listRefs('refs/cyberismo/')).toEqual([]);
    });
  });

  describe('gitVersion()', () => {
    it('reports the installed version', async () => {
      expect(await GitRepository.gitVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    });
  });
});
