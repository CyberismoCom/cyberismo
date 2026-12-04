// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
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
async function put(root: string, path: string, content: string | Buffer) {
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

    it('finds the git folder and the top folder from a project in a subfolder', async () => {
      const nested = join(dir, 'projects', 'one');
      await mkdir(join(nested, 'cardRoot'), { recursive: true });
      const inner = new GitRepository(nested);

      expect(await inner.commonDir()).toBe(await realpath(join(dir, '.git')));
      expect(await inner.showToplevel()).toBe(await realpath(dir));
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

    it('is true when only the project settings are ignored', async () => {
      await put(dir, '.gitignore', 'projects/*/.cards/local/\n');
      const nested = join(dir, 'projects', 'one');
      await put(nested, 'cardRoot/a.txt', 'a');
      await put(nested, '.cards/local/cardsConfig.json', '{}');
      expect(await new GitRepository(nested).isIgnored()).toBe(true);
    });

    it('throws for a folder that is not in a repository', async () => {
      const outside = await mkdtemp(join(tmpdir(), 'git-repository-none-'));
      try {
        await mkdir(join(outside, 'cardRoot'));
        await expect(new GitRepository(outside).isIgnored()).rejects.toThrow();
      } finally {
        await removeFolder(outside);
      }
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

    it('lists a worktree with a detached head', async () => {
      const worktree = join(worktrees, 'detached');
      await testGit(dir).raw(['worktree', 'add', '--detach', worktree, base]);

      expect((await repo.listWorktrees())[1]).toEqual({
        path: worktree,
        head: base,
      });
    });

    it('checks out the whole repository for a project in a subfolder', async () => {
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
        const gitDir = join(outer, '.git');
        const config = await readFile(join(gitDir, 'config'), 'utf-8');

        const worktree = join(worktrees, 'whole');
        await nested.addWorktree(worktree, 'changesets/whole', start);

        expect(existsSync(join(worktree, 'README.md'))).toBe(true);
        expect(
          existsSync(join(worktree, 'projects/two/cardRoot/other.txt')),
        ).toBe(true);
        // The repository's config is left as it was
        expect(await readFile(join(gitDir, 'config'), 'utf-8')).toBe(config);
        const [admin] = await readdir(join(gitDir, 'worktrees'));
        expect(
          existsSync(join(gitDir, 'worktrees', admin, 'config.worktree')),
        ).toBe(false);

        // The project opens at the same subfolder of the worktree
        const inWorktree = join(worktree, 'projects', 'one');
        const inner = new GitRepository(inWorktree);
        expect(await inner.pathInRepo()).toBe('projects/one');
        expect(await inner.commonDir()).toBe(await realpath(gitDir));
        expect(await inner.showToplevel()).toBe(worktree);
        expect(await inner.currentBranch()).toBe('changesets/whole');

        // and commits like any other, its own files only
        await put(inWorktree, 'cardRoot/card.txt', 'card');
        await put(worktree, 'projects/two/cardRoot/other.txt', 'changed');
        const head = await new GitManager(inWorktree).commit('Edit');
        expect(
          (await new GitHistory(project).changedFiles(start, head!)).map(
            (file) => file.path,
          ),
        ).toEqual(['cardRoot/card.txt']);
        expect(
          (
            await testGit(worktree).raw([
              'show',
              '--name-only',
              '--format=',
              head!,
            ])
          ).trim(),
        ).toBe('projects/one/cardRoot/card.txt');

        await nested.removeWorktree(worktree, true);
      } finally {
        await removeFolder(outer);
      }
    });
  });

  describe('sparse worktrees', () => {
    let outer: string;
    let project: string;
    let start: string;

    beforeEach(async () => {
      outer = await realpath(
        await mkdtemp(join(tmpdir(), 'git-repository-outer-')),
      );
      project = join(outer, 'projects', 'one');
      await put(outer, 'README.md', 'repository');
      await put(outer, 'projects/two/cardRoot/other.txt', 'other');
      await put(project, 'cardRoot/base.txt', 'base');
      await put(project, '.cards/local/cardsConfig.json', '{}');
      await new GitManager(outer).initialize();
      start = await new GitHistory(project).headCommit();
    });

    afterEach(async () => {
      await removeFolder(outer);
    });

    it('checks out only the project for a project in a subfolder', async () => {
      const nested = new GitRepository(project);
      const worktree = join(worktrees, 'sparse');

      await nested.addWorktree(
        worktree,
        'changesets/sparse',
        start,
        'projects/one',
      );

      const inWorktree = join(worktree, 'projects', 'one');
      expect(existsSync(join(inWorktree, 'cardRoot', 'base.txt'))).toBe(true);
      expect(existsSync(join(worktree, 'projects', 'two'))).toBe(false);
      // Files at the top of the repository come with a cone
      expect(existsSync(join(worktree, 'README.md'))).toBe(true);
      expect(await new GitManager(inWorktree).hasUncommittedChanges()).toBe(
        false,
      );
      expect((await testGit(worktree).status()).isClean()).toBe(true);
      // The sparse settings are the worktree's own: the repository only
      // learns that worktrees have settings of their own
      expect(
        await testGit(outer).raw(['config', 'extensions.worktreeConfig']),
      ).toBe('true\n');
      expect(existsSync(join(outer, 'projects', 'two', 'cardRoot'))).toBe(true);
      expect(
        (
          await testGit(outer)
            .raw(['sparse-checkout', 'list'])
            .catch(() => '')
        ).trim(),
      ).toBe('');

      // The project commits like any other, its own files only
      await put(inWorktree, 'cardRoot/card.txt', 'card');
      const head = await new GitManager(inWorktree).commit('Edit');
      expect(
        (
          await testGit(worktree).raw([
            'show',
            '--name-only',
            '--format=',
            head!,
          ])
        ).trim(),
      ).toBe('projects/one/cardRoot/card.txt');
      await nested.removeWorktree(worktree, true);
    });

    it('checks out an existing branch sparsely', async () => {
      await testGit(outer).raw(['branch', 'existing', start]);
      const worktree = join(worktrees, 'existing');

      await new GitRepository(project).addWorktree(
        worktree,
        'existing',
        undefined,
        'projects/one',
      );

      expect(existsSync(join(worktree, 'projects', 'one', 'cardRoot'))).toBe(
        true,
      );
      expect(existsSync(join(worktree, 'projects', 'two'))).toBe(false);
    });

    it('removes a sparse worktree that fails to check out, and its new branch', async () => {
      const nested = new GitRepository(project);
      const worktree = join(worktrees, 'failed');

      await expect(
        nested.addWorktree(worktree, 'changesets/failed', start, '../outside'),
      ).rejects.toThrow();

      expect(existsSync(worktree)).toBe(false);
      expect(
        (await nested.listWorktrees()).map((item) => item.branch),
      ).not.toContain('changesets/failed');
      await expect(
        new GitHistory(project).resolveRef('changesets/failed'),
      ).rejects.toThrow();
    });

    it('keeps a branch it did not create when a sparse checkout fails', async () => {
      await testGit(outer).raw(['branch', 'kept', start]);
      const nested = new GitRepository(project);

      await expect(
        nested.addWorktree(
          join(worktrees, 'kept'),
          'kept',
          undefined,
          '../outside',
        ),
      ).rejects.toThrow();

      expect(await new GitHistory(project).resolveRef('kept')).toBe(start);
    });
  });

  describe('currentBranch()', () => {
    it('names the branch, and nothing when the head is detached', async () => {
      const branch = (await testGit(dir).branch()).current;
      expect(await repo.currentBranch()).toBe(branch);

      await testGit(dir).raw(['checkout', '--detach']);
      expect(await repo.currentBranch()).toBeUndefined();
    });
  });

  describe('writeBlob() and readBlob()', () => {
    it('writes and reads back binary blob bytes', async () => {
      // Not valid UTF-8, with a NUL and line endings that must not change
      const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x89, 0x0a]);

      const oid = await repo.writeBlob(bytes);

      expect(oid).toMatch(/^[0-9a-f]{40}$/);
      expect(await new GitHistory(dir).readBlob(oid)).toEqual(bytes);
      // The same id a commit of the bytes would give
      await put(dir, 'cardRoot/image.png', bytes);
      const head = (await new GitManager(dir).commit('Image'))!;
      const [entry] = await new GitHistory(dir).listTree(head, [
        'cardRoot/image.png',
      ]);
      expect(entry.oid).toBe(oid);
    });

    it('refuses a name that is not a blob id', async () => {
      const history = new GitHistory(dir);
      await expect(history.readBlob('HEAD:cardRoot/base.txt')).rejects.toThrow(
        'Not an object id',
      );
      await expect(history.readBlob('0'.repeat(40))).rejects.toThrow('No blob');
      const tree = (await testGit(dir).revparse(['HEAD^{tree}'])).trim();
      await expect(history.readBlob(tree)).rejects.toThrow('No blob');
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

    it.each([
      ['2.34.1', false],
      ['2.35.9', false],
      ['2.36.0', true],
      ['2.36', true],
      ['git version 2.39.5 (Apple Git-154)', true],
      ['2.45.1.windows.1', true],
      ['unknown', false],
    ])('tells whether %s is recent enough for changesets', (version, ok) => {
      expect(GitRepository.isSupportedVersion(version)).toBe(ok);
    });
  });
});
