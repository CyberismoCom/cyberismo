// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';

import { toGitPath } from '../../../src/infra/git/git-config.js';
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

describe('GitHistory', { timeout: 30_000 }, () => {
  let dir: string;
  let gm: GitManager;
  let history: GitHistory;
  let base: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'git-history-test-'));
    await put(dir, 'cardRoot/base.txt', 'base');
    await put(dir, '.cards/local/cardsConfig.json', '{"name": "test"}');
    gm = new GitManager(dir);
    await gm.initialize();
    history = new GitHistory(dir);
    base = (await testGit(dir).revparse(['HEAD'])).trim();
  });

  afterEach(async () => {
    await rm(dir, {
      recursive: true,
      force: true,
      // Git may still be tidying the repository in the background
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  describe('resolveRef()', () => {
    it('resolves HEAD, branches and commits to a full hash', async () => {
      const branch = (await testGit(dir).branch()).current;
      expect(await history.headCommit()).toBe(base);
      expect(await history.resolveRef(branch)).toBe(base);
      expect(await history.resolveRef(base.slice(0, 8))).toBe(base);
    });

    it('throws for a ref that does not exist', async () => {
      await expect(history.resolveRef('no-such-branch')).rejects.toThrow();
    });
  });

  describe('isAncestor() and mergeBase()', () => {
    it('tells whether one commit is in the history of another', async () => {
      await put(dir, 'cardRoot/next.txt', 'next');
      const next = (await gm.commit('Next'))!;

      expect(await history.isAncestor(base, next)).toBe(true);
      expect(await history.isAncestor(next, base)).toBe(false);
      expect(await history.isAncestor(next, next)).toBe(true);
      expect(await history.mergeBase(base, next)).toBe(base);
    });

    it('finds where two branches parted', async () => {
      const git = testGit(dir);
      const trunk = (await git.branch()).current;
      await git.checkoutLocalBranch('side');
      await put(dir, 'cardRoot/side.txt', 'side');
      const side = (await gm.commit('Side'))!;
      await git.checkout(trunk);
      await put(dir, 'cardRoot/main.txt', 'main');
      const main = (await gm.commit('Main'))!;

      expect(await history.mergeBase(main, side)).toBe(base);
      expect(await history.isAncestor(side, main)).toBe(false);
      expect(await history.isAncestor(main, side)).toBe(false);
    });

    it('reports no common ancestor for unrelated histories', async () => {
      const git = testGit(dir);
      await git.raw(['checkout', '--orphan', 'unrelated']);
      await git.raw(['commit', '-m', 'Unrelated']);
      const unrelated = (await git.revparse(['HEAD'])).trim();

      expect(await history.mergeBase(base, unrelated)).toBeUndefined();
      expect(await history.isAncestor(base, unrelated)).toBe(false);
    });

    it('throws for a ref that does not exist', async () => {
      await expect(history.isAncestor('no-such-ref', base)).rejects.toThrow();
    });
  });

  describe('commits()', () => {
    it('lists every commit between two points, oldest first', async () => {
      await put(dir, 'cardRoot/one.txt', 'one');
      const one = (await gm.commit('One'))!;
      // A commit that touches no project content is listed too.
      await put(dir, 'README.md', 'readme');
      const git = testGit(dir);
      await git.add('README.md');
      await git.commit('Readme');
      const readme = (await git.revparse(['HEAD'])).trim();
      await put(dir, 'cardRoot/two.txt', 'two');
      const two = (await gm.commit('Two'))!;

      expect(await history.commits(base, two)).toEqual([one, readme, two]);
      expect(await history.commits(one, two)).toEqual([readme, two]);
      expect(await history.commits(two, base)).toEqual([]);
    });
  });

  describe('commitsOutsideProject()', () => {
    it('lists the commits that change files outside a project in a subfolder', async () => {
      const outer = await mkdtemp(join(tmpdir(), 'git-history-outer-'));
      try {
        const project = join(outer, 'projects', 'one');
        await put(outer, 'README.md', 'repository');
        await put(project, 'cardRoot/base.txt', 'base');
        await put(project, '.cards/local/cardsConfig.json', '{}');
        await new GitManager(outer).initialize();
        const nested = new GitHistory(project);
        const start = await nested.headCommit();
        const git = testGit(outer);

        await put(project, 'cardRoot/inside.txt', 'inside');
        await new GitManager(project).commit('Inside');
        await put(outer, 'README.md', 'changed');
        await put(project, 'cardRoot/both.txt', 'both');
        await git.add('.');
        await git.commit('Both');
        const both = await nested.headCommit();
        await put(outer, 'projects/two/cardRoot/other.txt', 'other');
        await git.add('.');
        await git.commit('Sibling');
        const sibling = await nested.headCommit();

        expect(await nested.commitsOutsideProject(start, sibling)).toEqual([
          both,
          sibling,
        ]);
        // Nothing is outside a project at the repository root
        expect(
          await new GitHistory(outer).commitsOutsideProject(start, sibling),
        ).toEqual([]);
      } finally {
        await rm(outer, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    });
  });

  describe('changedFiles()', () => {
    it('lists added, modified and deleted project files', async () => {
      await put(dir, 'cardRoot/new.txt', 'new');
      await put(dir, '.cards/local/cardsConfig.json', '{"name": "changed"}');
      await rm(join(dir, 'cardRoot', 'base.txt'));
      // Outside the project's content: not listed
      await put(dir, 'notes.txt', 'notes');
      await testGit(dir).add('notes.txt');
      const head = (await gm.commit('Change'))!;

      const changed = await history.changedFiles(base, head);
      expect(changed.sort((a, b) => a.path.localeCompare(b.path))).toEqual([
        { status: 'M', path: '.cards/local/cardsConfig.json' },
        { status: 'D', path: 'cardRoot/base.txt' },
        { status: 'A', path: 'cardRoot/new.txt' },
      ]);
    });

    it('reports a moved card folder as a rename', async () => {
      await put(
        dir,
        'cardRoot/a/index.adoc',
        'long enough content to be recognised as the same file',
      );
      const before = (await gm.commit('Add card'))!;
      await mkdir(join(dir, 'cardRoot', 'b'), { recursive: true });
      await rename(
        join(dir, 'cardRoot', 'a', 'index.adoc'),
        join(dir, 'cardRoot', 'b', 'index.adoc'),
      );
      await gm.commit('Move card');

      expect(await history.changedFiles(before, 'HEAD')).toEqual([
        {
          status: 'R',
          from: 'cardRoot/a/index.adoc',
          path: 'cardRoot/b/index.adoc',
          similarity: 100,
        },
      ]);
    });
  });

  describe('showFile() and readFileBytes()', () => {
    it('reads a file as it was at a commit', async () => {
      await put(dir, 'cardRoot/base.txt', 'changed ✓');
      const head = (await gm.commit('Change'))!;

      expect(await history.showFile(base, 'cardRoot/base.txt')).toBe('base');
      expect(await history.showFile(head, 'cardRoot/base.txt')).toBe(
        'changed ✓',
      );
    });

    it('reads bytes exactly as stored', async () => {
      // Not valid UTF-8, with a NUL and line endings that must not change
      const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x89, 0x50]);
      await put(dir, 'cardRoot/a/attachments/image.png', bytes);
      const head = (await gm.commit('Attach'))!;

      expect(
        await history.readFileBytes(head, 'cardRoot/a/attachments/image.png'),
      ).toEqual(bytes);
    });

    it('returns null for a file that does not exist at the commit', async () => {
      await put(dir, 'cardRoot/later.txt', 'later');
      await gm.commit('Later');

      expect(await history.showFile(base, 'cardRoot/later.txt')).toBeNull();
      expect(
        await history.readFileBytes(base, 'cardRoot/later.txt'),
      ).toBeNull();
    });

    it('throws for a commit that does not exist', async () => {
      await expect(
        history.showFile('no-such-ref', 'cardRoot/base.txt'),
      ).rejects.toThrow();
    });

    it('returns null for a folder', async () => {
      await put(dir, 'cardRoot/a/attachments/image.png', 'image');
      const head = (await gm.commit('Attach'))!;

      expect(await history.readFileBytes(head, 'cardRoot/a')).toBeNull();
      expect(await history.showFile(head, 'cardRoot')).toBeNull();
    });

    it('reads a path written with the platform separator', async () => {
      await put(dir, 'cardRoot/a/index.adoc', 'a');
      const head = (await gm.commit('Card'))!;

      expect(
        await history.showFile(head, join('cardRoot', 'a', 'index.adoc')),
      ).toBe('a');
    });
  });

  describe('toGitPath()', () => {
    it('turns Windows separators into slashes, and only those', () => {
      expect(toGitPath('cardRoot\\a\\index.adoc', '\\')).toBe(
        'cardRoot/a/index.adoc',
      );
      expect(toGitPath('cardRoot/a/b\\c.txt', '/')).toBe('cardRoot/a/b\\c.txt');
    });
  });

  describe('readFiles()', () => {
    it('reads many files at commits in one go', async () => {
      await put(dir, 'cardRoot/one.txt', 'first');
      const first = (await gm.commit('One'))!;
      await put(dir, 'cardRoot/one.txt', 'second ✓\nwith two lines\n');
      await gm.commit('Two');

      expect(
        await history.readFiles([
          { ref: first, path: 'cardRoot/one.txt' },
          { ref: 'HEAD', path: 'cardRoot/one.txt' },
          { ref: 'HEAD', path: 'cardRoot/missing.txt' },
          { ref: 'no-such-ref', path: 'cardRoot/one.txt' },
          { ref: first, path: 'cardRoot/base.txt' },
        ]),
      ).toEqual(['first', 'second ✓\nwith two lines\n', null, null, 'base']);
    });

    it('gives null for a folder, and reads the files around it', async () => {
      await put(dir, 'cardRoot/a/index.adoc', 'a');
      await gm.commit('Card');

      expect(
        await history.readFiles([
          { ref: 'HEAD', path: 'cardRoot/a' },
          { ref: 'HEAD', path: 'cardRoot/a/index.adoc' },
        ]),
      ).toEqual([null, 'a']);
    });

    it('refuses a path with a line break', async () => {
      await expect(
        history.readFiles([{ ref: 'HEAD', path: 'cardRoot/a\nb' }]),
      ).rejects.toThrow('line break');
    });

    it('reads nothing when asked for nothing', async () => {
      expect(await history.readFiles([])).toEqual([]);
    });
  });

  describe('log()', () => {
    it('lists the commits between two points with who made them', async () => {
      await put(dir, 'cardRoot/a.txt', 'a');
      await gm.commit(
        'First edit',
        { name: 'Alice', email: 'alice@example.com' },
        { 'Cyberismo-Agent': 'claude-code' },
      );
      // Outside the project's content: not listed
      await put(dir, 'notes.txt', 'notes');
      await testGit(dir).add('notes.txt');
      await testGit(dir).commit('Notes');
      await put(dir, 'cardRoot/b.txt', 'b');
      await put(dir, '.cards/local/cardsConfig.json', '{"name": "b"}');
      await gm.commit(
        'Second edit',
        { name: 'Bob', email: 'bob@example.com' },
        {},
        {
          authorDate: { at: new Date('2026-01-02T03:04:05Z'), timeZone: 'UTC' },
        },
      );

      const log = await history.log(base, 'HEAD');
      expect(log).toEqual([
        {
          hash: await history.headCommit(),
          author: { name: 'Bob', email: 'bob@example.com' },
          date: expect.any(String),
          subject: 'Second edit',
          trailers: {},
          files: ['.cards/local/cardsConfig.json', 'cardRoot/b.txt'],
        },
        {
          hash: expect.any(String),
          author: { name: 'Alice', email: 'alice@example.com' },
          date: expect.any(String),
          subject: 'First edit',
          trailers: { 'Cyberismo-Agent': 'claude-code' },
          files: ['cardRoot/a.txt'],
        },
      ]);
      // Older git writes UTC as '+00:00', newer as 'Z'
      expect(new Date(log[0].date).toISOString()).toBe(
        '2026-01-02T03:04:05.000Z',
      );
      expect(await history.log('HEAD', base)).toEqual([]);
    });
  });

  describe('file names that git would quote', () => {
    async function expectNamesAsTheyAre(names: string[]) {
      for (const name of names) {
        await put(dir, name, name);
      }
      const head = (await gm.commit('Attach'))!;

      expect((await history.log(base, head))[0].files).toEqual(
        [...names].sort(),
      );
      expect(
        (await history.changedFiles(base, head)).map((file) => file.path),
      ).toEqual([...names].sort());
      expect(
        (await history.listTree(head, ['cardRoot/a'])).map(
          (entry) => entry.path,
        ),
      ).toEqual([...names].sort());
      expect(
        await history.readFiles(names.map((path) => ({ ref: head, path }))),
      ).toEqual(names);
      expect(await history.showFile(head, names[0])).toBe(names[0]);
    }

    it('gives the names as they are', async () => {
      await expectNamesAsTheyAre([
        'cardRoot/a/attachments/kuva ä.png',
        'cardRoot/a/attachments/ space ö.txt',
      ]);
    });

    // Windows allows neither a double quote nor a backslash in a file name
    it.skipIf(process.platform === 'win32')(
      'gives names with quotes and backslashes as they are',
      async () => {
        await expectNamesAsTheyAre([
          'cardRoot/a/attachments/ space "quoted" \\ back.txt',
        ]);
      },
    );
  });

  describe('log() details', () => {
    it('reads trailers written without a space, and both paths of a move', async () => {
      await put(
        dir,
        'cardRoot/a/index.adoc',
        'long enough content to be recognised as the same file',
      );
      await gm.commit('Add card');
      const before = await history.headCommit();
      await mkdir(join(dir, 'cardRoot', 'b'), { recursive: true });
      await rename(
        join(dir, 'cardRoot', 'a', 'index.adoc'),
        join(dir, 'cardRoot', 'b', 'index.adoc'),
      );
      const git = testGit(dir);
      await git.add(['cardRoot']);
      await git.raw([
        'commit',
        '-m',
        'Move card',
        '-m',
        'Cyberismo-Agent:claude-code\nReviewed-by: Alice <alice@example.com>',
      ]);

      const [move] = await history.log(before, 'HEAD');
      expect(move.trailers).toEqual({
        'Cyberismo-Agent': 'claude-code',
        'Reviewed-by': 'Alice <alice@example.com>',
      });
      expect(move.files).toEqual([
        'cardRoot/a/index.adoc',
        'cardRoot/b/index.adoc',
      ]);
    });
  });

  describe('listTree()', () => {
    it('lists the files under paths with their object ids', async () => {
      await put(dir, 'cardRoot/a/index.adoc', 'a');
      await put(dir, 'cardRoot/a/c/b/index.adoc', 'b');
      const head = (await gm.commit('Cards'))!;

      const entries = await history.listTree(head, ['cardRoot/a']);
      expect(entries.map((entry) => entry.path)).toEqual([
        'cardRoot/a/c/b/index.adoc',
        'cardRoot/a/index.adoc',
      ]);
      expect(entries[1].oid).toBe(
        (await testGit(dir).revparse([`${head}:cardRoot/a/index.adoc`])).trim(),
      );
      expect(await history.listTree(base, ['cardRoot/a'])).toEqual([]);
    });
  });

  describe('diffHunks()', () => {
    it('gives the lines that differ between two blobs', async () => {
      const repository = new GitRepository(dir);
      const before = await repository.writeBlob(Buffer.from('a\nb\nc\n'));
      const after = await repository.writeBlob(Buffer.from('z\na\nB\nc\n'));

      expect(await history.diffHunks(before, after)).toEqual([
        { from: { start: 0, count: 0 }, to: { start: 1, count: 1 } },
        { from: { start: 2, count: 1 }, to: { start: 3, count: 1 } },
      ]);
      expect(await history.diffHunks(before, before)).toEqual([]);
      await expect(history.diffHunks('HEAD', after)).rejects.toThrow();
    });
  });

  describe('a project in a subfolder of its repository', () => {
    let repo: string;
    let project: string;

    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), 'git-history-nested-'));
      project = join(repo, 'projects', 'one');
      await put(repo, 'README.md', 'repository');
      await put(project, 'cardRoot/base.txt', 'base');
      await put(project, '.cards/local/cardsConfig.json', '{}');
      await new GitManager(repo).initialize();
    });

    afterEach(async () => {
      await rm(repo, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    });

    it('takes and gives paths relative to the project', async () => {
      const nested = new GitHistory(project);
      const start = await nested.headCommit();
      await put(project, 'cardRoot/base.txt', 'changed');
      await put(project, 'cardRoot/new.txt', 'new');
      const head = (await new GitManager(project).commit('Change'))!;

      expect(
        (await nested.changedFiles(start, head)).map((file) => file.path),
      ).toEqual(['cardRoot/base.txt', 'cardRoot/new.txt']);
      expect(await nested.showFile(start, 'cardRoot/base.txt')).toBe('base');
      expect(
        await nested.readFiles([
          { ref: start, path: 'cardRoot/base.txt' },
          { ref: head, path: 'cardRoot/base.txt' },
        ]),
      ).toEqual(['base', 'changed']);
      expect((await nested.log(start, head))[0].files).toEqual([
        'cardRoot/base.txt',
        'cardRoot/new.txt',
      ]);
      expect(
        (await nested.listTree(head, ['cardRoot'])).map((entry) => entry.path),
      ).toEqual(['cardRoot/base.txt', 'cardRoot/new.txt']);
    });

    it('reads files from the project in a worktree', async () => {
      const worktrees = await mkdtemp(join(tmpdir(), 'git-history-worktree-'));
      try {
        const start = await new GitHistory(project).headCommit();
        const worktree = join(worktrees, 'one');
        await new GitRepository(project).addWorktree(worktree, 'side', start);
        const inWorktree = join(worktree, 'projects', 'one');
        await put(inWorktree, 'cardRoot/base.txt', 'in worktree');
        const head = (await new GitManager(inWorktree).commit('Side'))!;

        const history = new GitHistory(inWorktree);
        expect(
          await history.readFiles([
            { ref: start, path: 'cardRoot/base.txt' },
            { ref: head, path: 'cardRoot/base.txt' },
            { ref: 'HEAD', path: 'cardRoot' },
          ]),
        ).toEqual(['base', 'in worktree', null]);
        expect(await history.showFile('HEAD', 'cardRoot/base.txt')).toBe(
          'in worktree',
        );
      } finally {
        await rm(worktrees, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    });
  });
});
