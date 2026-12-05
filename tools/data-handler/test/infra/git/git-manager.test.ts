// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, describe, beforeEach, afterEach, vi } from 'vitest';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rename,
  rm,
  utimes,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simpleGit } from 'simple-git';

import { GitManager } from '../../../src/infra/git/git-manager.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';

/** Create a simpleGit instance with a test identity so tests work without global git config. */
function testGit(dir: string) {
  return simpleGit(dir, {
    config: ['user.name=Test', 'user.email=test@test.com'],
  });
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

describe('GitManager', () => {
  let dir: string;
  let gm: GitManager;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'git-manager-test-'));
    // Create the directories with baseline content (git doesn't track empty dirs)
    await mkdir(join(dir, 'cardRoot'), { recursive: true });
    await mkdir(join(dir, '.cards', 'local'), { recursive: true });
    await writeFile(
      join(dir, '.cards', 'local', 'cardsConfig.json'),
      '{"name": "test"}',
    );
    gm = new GitManager(dir);
    await gm.initialize();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await removeFolder(dir);
  });

  describe('initialize()', () => {
    it('should create a git repo if none exists', async () => {
      const git = testGit(dir);
      const isRepo = await git.checkIsRepo();
      expect(isRepo).toBe(true);

      // Should have at least one commit (the initial commit)
      const log = await git.log();
      expect(log.total).toBe(1);
    });

    it('should be idempotent on an existing repo', async () => {
      await gm.initialize(); // second call

      const git = testGit(dir);
      const isRepo = await git.checkIsRepo();
      expect(isRepo).toBe(true);

      // Should still have only the initial commit
      const log = await git.log();
      expect(log.total).toBe(1);
    });
  });

  describe('commit()', () => {
    it('should stage and commit changes in cardRoot and .cards', async () => {
      // Create a file in cardRoot
      await writeFile(join(dir, 'cardRoot', 'test.json'), '{"key": "value"}');
      await gm.commit('Test commit');

      const git = testGit(dir);
      const log = await git.log();
      expect(log.latest!.message).toBe('Test commit');
    });

    it('should be a no-op when nothing changed', async () => {
      // Commit the baseline files first
      await gm.commit('Baseline');

      const git = testGit(dir);
      const logBefore = await git.log();
      await gm.commit('Should not appear');
      const logAfter = await git.log();

      expect(logAfter.total).toBe(logBefore.total);
    });

    it('should commit a change that only renames files', async () => {
      await writeFile(join(dir, 'cardRoot', 'before.txt'), 'content');
      await gm.commit('Add');
      await rename(
        join(dir, 'cardRoot', 'before.txt'),
        join(dir, 'cardRoot', 'after.txt'),
      );
      await gm.commit('Rename');

      const log = await testGit(dir).log();
      expect(log.latest!.message).toBe('Rename');
      expect(await gm.hasUncommittedChanges()).toBe(false);
    });

    it('should use per-commit author when provided', async () => {
      const author = { name: 'Test User', email: 'test@example.com' };

      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit('Authored commit', author);

      const git = testGit(dir);
      const log = await git.log();
      expect(log.latest!.author_name).toBe('Test User');
      expect(log.latest!.author_email).toBe('test@example.com');
    });

    it('should append trailers as the last paragraph', async () => {
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit('With trailers', undefined, {
        'Cyberismo-Agent': 'claude-code',
      });

      const git = testGit(dir);
      expect(await git.raw(['log', '-1', '--format=%B'])).toBe(
        'With trailers\n\nCyberismo-Agent: claude-code\n\n',
      );
    });

    it('should keep each trailer value on one line', async () => {
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit('Sanitised', undefined, {
        'Cyberismo-Agent': ' Claude\r\n\tCode\u0000\nCyberismo-Agent: forged ',
        Empty: ' \n ',
      });

      const trailers = await testGit(dir).raw([
        'log',
        '-1',
        '--format=%(trailers:only)',
      ]);
      expect(trailers.trim().split('\n')).toEqual([
        'Cyberismo-Agent: Claude Code Cyberismo-Agent: forged',
      ]);
    });
  });

  describe('commit() of the project alone', () => {
    it('leaves changes staged outside the project out of the commit', async () => {
      const git = testGit(dir);
      await writeFile(join(dir, 'notes.txt'), 'notes');
      await git.add('notes.txt');
      await writeFile(join(dir, 'cardRoot', 'card.txt'), 'card');

      const head = await gm.commit('Card');

      expect(
        (await git.raw(['show', '--name-only', '--format=', head!])).trim(),
      ).toBe('cardRoot/card.txt');
      // Still staged, for whoever staged it
      expect((await git.raw(['diff', '--cached', '--name-only'])).trim()).toBe(
        'notes.txt',
      );
    });

    it('does not commit when only changes outside the project are staged', async () => {
      const git = testGit(dir);
      const before = (await git.revparse(['HEAD'])).trim();
      await writeFile(join(dir, 'notes.txt'), 'notes');
      await git.add('notes.txt');

      expect(await gm.commit('Nothing')).toBeUndefined();
      expect((await git.revparse(['HEAD'])).trim()).toBe(before);
    });

    it('commits a change to .cards alone, and a deleted folder', async () => {
      const git = testGit(dir);
      // cardRoot is still empty, so git has no record of it
      await writeFile(
        join(dir, '.cards', 'local', 'cardsConfig.json'),
        '{"name": "changed"}',
      );
      const config = await gm.commit('Config');
      expect(
        (await git.raw(['show', '--name-only', '--format=', config!])).trim(),
      ).toBe('.cards/local/cardsConfig.json');
      await writeFile(join(dir, 'cardRoot', 'card.txt'), 'card');
      await gm.commit('Card');
      await rm(join(dir, 'cardRoot'), { recursive: true });
      const head = await gm.commit('Delete');

      expect(
        (await git.raw(['show', '--name-status', '--format=', head!])).trim(),
      ).toBe('D\tcardRoot/card.txt');
      expect(await gm.hasUncommittedChanges()).toBe(false);
    });

    it('commits only its own project in a repository that holds more', async () => {
      const git = testGit(dir);
      const project = join(dir, 'projects', 'one');
      await mkdir(join(project, 'cardRoot'), { recursive: true });
      await mkdir(join(dir, 'projects', 'two', 'cardRoot'), {
        recursive: true,
      });
      await writeFile(join(dir, 'projects', 'two', 'cardRoot', 'b.txt'), 'b');
      await git.add('projects/two');
      await writeFile(join(project, 'cardRoot', 'a.txt'), 'a');
      await mkdir(join(project, '.cards'), { recursive: true });
      await writeFile(join(project, '.cards', 'c.json'), '{}');

      const head = await new GitManager(project).commit('One');

      expect(
        (await git.raw(['show', '--name-only', '--format=', head!]))
          .trim()
          .split('\n'),
      ).toEqual(['projects/one/.cards/c.json', 'projects/one/cardRoot/a.txt']);
      expect((await git.raw(['diff', '--cached', '--name-only'])).trim()).toBe(
        'projects/two/cardRoot/b.txt',
      );
    });

    it('refuses, with nothing staged, while a merge is in progress', async () => {
      const git = testGit(dir);
      const main = (await git.branch()).current;
      await git.checkoutLocalBranch('other');
      await writeFile(join(dir, 'notes.txt'), 'notes');
      await git.add('notes.txt');
      await git.commit('Notes');
      await git.checkout(main);
      // Stops where a merge with resolved conflicts would, before the commit
      await git.raw(['merge', '--no-ff', '--no-commit', 'other']);
      const head = (await git.revparse(['HEAD'])).trim();
      await writeFile(join(dir, 'cardRoot', 'card.txt'), 'card');

      await expect(gm.commit('Card')).rejects.toThrow('merge is in progress');
      expect((await git.revparse(['HEAD'])).trim()).toBe(head);
      expect((await git.raw(['diff', '--cached', '--name-only'])).trim()).toBe(
        'notes.txt',
      );
      // So the write can be rolled back
      await gm.rollback();
      await expect(
        readFile(join(dir, 'cardRoot', 'card.txt'), 'utf-8'),
      ).rejects.toThrow('ENOENT');
    });
  });

  describe('commit() with an author date', () => {
    it('records when the change was made', async () => {
      const at = new Date('2026-01-02T03:04:05Z');
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit(
        'Made earlier',
        { name: 'Test User', email: 'test@example.com' },
        {},
        { authorDate: { at, timeZone: 'UTC' } },
      );

      const dates = await testGit(dir).raw(['log', '-1', '--format=%at %ct']);
      const [authored, committed] = dates.trim().split(' ');
      expect(Number(authored)).toBe(at.getTime() / 1000);
      expect(Number(committed)).toBeGreaterThan(Number(authored));
    });

    // Kiritimati is UTC+14 all year and Kathmandu UTC+5:45; neither is the
    // zone of a test runner.
    it.each([
      ['Pacific/Kiritimati', '+1400'],
      ['Asia/Kathmandu', '+0545'],
      ['UTC', '+0000'],
      ['-03:30', '-0330'],
    ])('shows the author date in the time zone %s', async (timeZone, zone) => {
      const at = new Date('2026-01-02T03:04:05Z');
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit(
        'Made elsewhere',
        undefined,
        {},
        { authorDate: { at, timeZone } },
      );

      const date = await testGit(dir).raw([
        'log',
        '-1',
        '--format=%ad',
        '--date=raw',
      ]);
      expect(date.trim()).toBe(`${at.getTime() / 1000} ${zone}`);
    });
  });

  describe('resetKeep()', () => {
    it('moves the branch back and keeps unrelated local changes', async () => {
      const git = testGit(dir);
      await gm.commit('Baseline');
      const before = (await git.revparse(['HEAD'])).trim();
      await writeFile(join(dir, 'cardRoot', 'added.txt'), 'added');
      await gm.commit('Add');
      await writeFile(join(dir, 'cardRoot', 'local.txt'), 'local');

      await gm.resetKeep(before);

      expect((await git.revparse(['HEAD'])).trim()).toBe(before);
      await expect(
        readFile(join(dir, 'cardRoot', 'added.txt'), 'utf-8'),
      ).rejects.toThrow('ENOENT');
      expect(await readFile(join(dir, 'cardRoot', 'local.txt'), 'utf-8')).toBe(
        'local',
      );
    });

    it('refuses to overwrite a local change', async () => {
      const git = testGit(dir);
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'one');
      await gm.commit('One');
      const before = (await git.revparse(['HEAD'])).trim();
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'two');
      await gm.commit('Two');
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'local');

      await expect(gm.resetKeep(before)).rejects.toThrow();
      expect(await readFile(join(dir, 'cardRoot', 'file.txt'), 'utf-8')).toBe(
        'local',
      );
    });
  });

  describe('fastForward()', () => {
    it('moves the branch forward and updates the files', async () => {
      const git = testGit(dir);
      // A tracked file keeps cardRoot when a checkout empties it
      await writeFile(join(dir, 'cardRoot', 'base.txt'), 'base');
      await gm.commit('Baseline');
      const trunk = (await git.branch()).current;
      await git.checkoutLocalBranch('ahead');
      await writeFile(join(dir, 'cardRoot', 'ahead.txt'), 'ahead');
      const ahead = (await gm.commit('Ahead'))!;
      await git.checkout(trunk);

      expect(await gm.fastForward('ahead')).toBe(ahead);
      expect(await readFile(join(dir, 'cardRoot', 'ahead.txt'), 'utf-8')).toBe(
        'ahead',
      );
      // Already there: nothing to do
      expect(await gm.fastForward(ahead)).toBe(ahead);
    });

    it('refuses when the branch has commits the target does not', async () => {
      const git = testGit(dir);
      // A tracked file keeps cardRoot when a checkout empties it
      await writeFile(join(dir, 'cardRoot', 'base.txt'), 'base');
      await gm.commit('Baseline');
      const trunk = (await git.branch()).current;
      await git.checkoutLocalBranch('side');
      await writeFile(join(dir, 'cardRoot', 'side.txt'), 'side');
      await gm.commit('Side');
      await git.checkout(trunk);
      await writeFile(join(dir, 'cardRoot', 'main.txt'), 'main');
      const main = (await gm.commit('Main'))!;

      await expect(gm.fastForward('side')).rejects.toThrow();
      expect((await git.revparse(['HEAD'])).trim()).toBe(main);
      expect(await gm.hasUncommittedChanges()).toBe(false);
    });

    it('tries again while another git process holds the index', async () => {
      const git = testGit(dir);
      await writeFile(join(dir, 'cardRoot', 'base.txt'), 'base');
      await gm.commit('Baseline');
      const trunk = (await git.branch()).current;
      await git.checkoutLocalBranch('ahead');
      await writeFile(join(dir, 'cardRoot', 'ahead.txt'), 'ahead');
      const ahead = (await gm.commit('Ahead'))!;
      await git.checkout(trunk);
      // Another process takes the index, and lets it go a moment later
      const lock = join(dir, '.git', 'index.lock');
      await writeFile(lock, '');
      setTimeout(() => void rm(lock, { force: true }), 50);

      expect(await gm.fastForward('ahead')).toBe(ahead);
    });
  });

  describe('fastForward() with local changes', () => {
    it('refuses, changing nothing, when it would overwrite a local change', async () => {
      const git = testGit(dir);
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'base');
      await gm.commit('Baseline');
      const trunk = (await git.branch()).current;
      const base = (await git.revparse(['HEAD'])).trim();
      await git.checkoutLocalBranch('ahead');
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'ahead');
      await gm.commit('Ahead');
      await git.checkout(trunk);
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'local');

      await expect(gm.fastForward('ahead')).rejects.toThrow();
      expect((await git.revparse(['HEAD'])).trim()).toBe(base);
      expect(await readFile(join(dir, 'cardRoot', 'file.txt'), 'utf-8')).toBe(
        'local',
      );
    });
  });

  describe('refs that are also file names', () => {
    it('takes the name as a ref', async () => {
      const git = testGit(dir);
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'one');
      await gm.commit('One');
      const before = (await git.revparse(['HEAD'])).trim();
      await git.raw(['branch', 'cardRoot']);
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'two');
      await gm.commit('Two');

      await gm.resetKeep('cardRoot');
      expect((await git.revparse(['HEAD'])).trim()).toBe(before);
    });
  });

  describe(
    'rebuilding a branch on a detached head',
    { timeout: 30_000 },
    () => {
      let worktrees: string;
      let worktree: string;
      let base: string;
      let wt: GitManager;

      beforeEach(async () => {
        // A tracked file keeps cardRoot when a checkout empties it
        await writeFile(join(dir, 'cardRoot', 'base.txt'), 'base');
        await writeFile(join(dir, 'README.md'), 'readme');
        await testGit(dir).add('README.md');
        await gm.commit('Baseline');
        base = (await testGit(dir).revparse(['HEAD'])).trim();
        worktrees = await mkdtemp(join(tmpdir(), 'git-manager-worktrees-'));
        worktree = join(worktrees, 'one');
        await new GitRepository(dir).addWorktree(worktree, 'changes', base);
        wt = new GitManager(worktree);
        await writeFile(join(worktree, 'cardRoot', 'first.txt'), 'first');
        await wt.commit('First');
      });

      afterEach(async () => {
        await removeFolder(worktrees);
      });

      it('commits on a detached head and moves the branch there', async () => {
        const git = testGit(worktree);
        const oldHead = (await git.revparse(['changes'])).trim();
        await wt.checkoutDetached(base);
        expect(
          await new GitRepository(worktree).currentBranch(),
        ).toBeUndefined();
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'rebuilt');
        const rebuilt = (await wt.commit('Rebuilt'))!;
        // The branch did not move with the commit
        expect((await git.revparse(['changes'])).trim()).toBe(oldHead);

        await wt.moveBranchHere('changes', oldHead);

        expect((await git.revparse(['changes'])).trim()).toBe(rebuilt);
        expect(await new GitRepository(worktree).currentBranch()).toBe(
          'changes',
        );
        expect(await wt.hasUncommittedChanges()).toBe(false);
        await expect(
          readFile(join(worktree, 'cardRoot', 'first.txt'), 'utf-8'),
        ).rejects.toThrow('ENOENT');
        // Done already: nothing to do
        await wt.moveBranchHere('changes', rebuilt);
        expect((await git.revparse(['changes'])).trim()).toBe(rebuilt);
        // Here, but not where the caller expects
        await expect(wt.moveBranchHere('changes', oldHead)).rejects.toThrow(
          'checked out here',
        );
      });

      it('moves the branch only from where the caller expects', async () => {
        const git = testGit(worktree);
        const oldHead = (await git.revparse(['changes'])).trim();
        await wt.checkoutDetached(base);
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'rebuilt');
        await wt.commit('Rebuilt');

        await expect(wt.moveBranchHere('changes', base)).rejects.toThrow();
        expect((await git.revparse(['changes'])).trim()).toBe(oldHead);
        expect(
          await new GitRepository(worktree).currentBranch(),
        ).toBeUndefined();

        // A branch deleted meanwhile is not created again
        await git.raw(['branch', '-D', 'changes']);
        await expect(wt.moveBranchHere('changes', oldHead)).rejects.toThrow();
        await expect(git.revparse(['--verify', 'changes'])).rejects.toThrow();
      });

      it('does not move a branch that another worktree checked out', async () => {
        const git = testGit(worktree);
        const oldHead = (await git.revparse(['changes'])).trim();
        await wt.checkoutDetached(base);
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'rebuilt');
        await wt.commit('Rebuilt');
        // Nothing stops this while the branch is not checked out
        await new GitRepository(dir).addWorktree(
          join(worktrees, 'two'),
          'changes',
        );

        await expect(wt.moveBranchHere('changes', oldHead)).rejects.toThrow(
          'another worktree',
        );
        expect((await git.revparse(['changes'])).trim()).toBe(oldHead);
      });

      it('force-checks-out a branch, dropping a half-built state', async () => {
        const git = testGit(worktree);
        const oldHead = (await git.revparse(['changes'])).trim();
        await wt.checkoutDetached(base);
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'rebuilt');
        await wt.commit('Rebuilt');
        // Half-built: changed, staged and untracked project files
        await writeFile(join(worktree, 'cardRoot', 'base.txt'), 'changed');
        await writeFile(join(worktree, 'cardRoot', 'staged.txt'), 'staged');
        await git.add('cardRoot/staged.txt');
        await mkdir(join(worktree, '.cards', 'local'), { recursive: true });
        await writeFile(join(worktree, '.cards', 'local', 'new.json'), '{}');
        // A change outside the project
        await writeFile(join(worktree, 'README.md'), 'edited');

        await wt.forceCheckout('changes');

        expect(await new GitRepository(worktree).currentBranch()).toBe(
          'changes',
        );
        expect((await git.revparse(['HEAD'])).trim()).toBe(oldHead);
        expect(await wt.hasUncommittedChanges()).toBe(false);
        expect(
          await readFile(join(worktree, 'cardRoot', 'base.txt'), 'utf-8'),
        ).toBe('base');
        for (const gone of [
          'cardRoot/rebuilt.txt',
          'cardRoot/staged.txt',
          '.cards/local/new.json',
        ]) {
          await expect(readFile(join(worktree, gone), 'utf-8')).rejects.toThrow(
            'ENOENT',
          );
        }
        expect(await readFile(join(worktree, 'README.md'), 'utf-8')).toBe(
          'edited',
        );
      });

      it('force-checks-out a branch, keeping the changes made by hand', async () => {
        const git = testGit(worktree);
        const oldHead = (await git.revparse(['changes'])).trim();
        await wt.checkoutDetached(base);
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'rebuilt');
        await wt.commit('Rebuilt');
        // By hand: a file changed, one new and one deleted
        await writeFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'by hand');
        await writeFile(join(worktree, 'cardRoot', 'hand.txt'), 'new');
        await rm(join(worktree, 'cardRoot', 'base.txt'));

        await wt.forceCheckoutKeepingEdits('changes');

        expect(await new GitRepository(worktree).currentBranch()).toBe(
          'changes',
        );
        expect((await git.revparse(['HEAD'])).trim()).toBe(oldHead);
        expect(
          await readFile(join(worktree, 'cardRoot', 'rebuilt.txt'), 'utf-8'),
        ).toBe('by hand');
        expect(
          await readFile(join(worktree, 'cardRoot', 'hand.txt'), 'utf-8'),
        ).toBe('new');
        await expect(
          readFile(join(worktree, 'cardRoot', 'base.txt'), 'utf-8'),
        ).rejects.toThrow('ENOENT');
        expect(await git.raw(['status', '--porcelain'])).toBe(
          ' D cardRoot/base.txt\n?? cardRoot/hand.txt\n?? cardRoot/rebuilt.txt\n',
        );
      });
    },
  );

  describe('rollback()', () => {
    it('should restore modified files to last committed state', async () => {
      // Commit a file
      const filePath = join(dir, 'cardRoot', 'data.json');
      await writeFile(filePath, 'original');
      await gm.commit('Add data');

      // Modify the file
      await writeFile(filePath, 'modified');
      const contentBefore = await readFile(filePath, 'utf-8');
      expect(contentBefore).toBe('modified');

      // Rollback
      await gm.rollback();

      const contentAfter = await readFile(filePath, 'utf-8');
      expect(contentAfter).toBe('original');
    });

    it('should remove new untracked files', async () => {
      // Create a new untracked file
      const newFile = join(dir, 'cardRoot', 'untracked.txt');
      await writeFile(newFile, 'should be removed');

      // Rollback
      await gm.rollback();

      await expect(readFile(newFile, 'utf-8')).rejects.toThrow('ENOENT');
    });
  });

  describe('saveEdits()', () => {
    it('saves the edits of the project in a commit, touching neither the files nor the index', async () => {
      await writeFile(join(dir, 'cardRoot', 'kept.txt'), 'committed');
      await writeFile(join(dir, 'cardRoot', 'gone.txt'), 'committed');
      await gm.commit('Base');
      const git = testGit(dir);
      const head = (await git.revparse(['HEAD'])).trim();
      await writeFile(join(dir, 'cardRoot', 'kept.txt'), 'edited');
      await rm(join(dir, 'cardRoot', 'gone.txt'));
      await writeFile(join(dir, 'cardRoot', 'new.txt'), 'new');
      await writeFile(join(dir, 'cardRoot', 'staged.txt'), 'staged');
      await git.add('cardRoot/staged.txt');
      await writeFile(join(dir, 'outside.txt'), 'not the project');
      const status = await git.raw(['status', '--porcelain']);

      const commit = await gm.saveEdits('Saved');

      expect(commit).toMatch(/^[0-9a-f]{40}$/);
      expect(await git.raw(['status', '--porcelain'])).toBe(status);
      expect((await git.revparse(['HEAD'])).trim()).toBe(head);
      expect(await git.raw(['log', '-1', '--format=%P %s', commit!])).toBe(
        `${head} Saved\n`,
      );
      expect(
        await git.raw(['ls-tree', '-r', '--name-only', commit!, 'cardRoot']),
      ).toBe('cardRoot/kept.txt\ncardRoot/new.txt\ncardRoot/staged.txt\n');
      expect(await git.show([`${commit}:cardRoot/kept.txt`])).toBe('edited');
      expect(
        await git.raw(['ls-tree', '--name-only', commit!, 'outside.txt']),
      ).toBe('');
    });

    it('saves nothing when the project has no edits', async () => {
      await writeFile(join(dir, 'outside.txt'), 'not the project');

      expect(await gm.saveEdits('Saved')).toBeUndefined();
    });
  });

  describe('tagVersion()', () => {
    it('should create an annotated tag with v prefix', async () => {
      await gm.tagVersion('1.0.0', 'Release v1.0.0');

      const git = testGit(dir);
      const tags = await git.tags();
      expect(tags.all).toContain('v1.0.0');
      const message = await git.raw(['tag', '-l', '-n1', 'v1.0.0']);
      expect(message).toContain('Release v1.0.0');
    });

    it('should use tag name as default message', async () => {
      await gm.tagVersion('2.0.0');

      const git = testGit(dir);
      const tags = await git.tags();
      expect(tags.all).toContain('v2.0.0');
      const message = await git.raw(['tag', '-l', '-n1', 'v2.0.0']);
      expect(message).toContain('v2.0.0');
    });
  });

  describe('listVersionTags()', () => {
    it('should return empty array when no tags exist', async () => {
      const tags = await gm.listVersionTags();
      expect(tags).toEqual([]);
    });

    it('should list version tags sorted by version descending', async () => {
      // Create tags in non-sorted order
      await gm.tagVersion('1.0.0');
      await writeFile(join(dir, 'cardRoot', 'a.txt'), 'a');
      await gm.commit('change 1');
      await gm.tagVersion('2.0.0');
      await writeFile(join(dir, 'cardRoot', 'b.txt'), 'b');
      await gm.commit('change 2');
      await gm.tagVersion('1.1.0');

      const tags = await gm.listVersionTags();
      expect(tags).toEqual(['v2.0.0', 'v1.1.0', 'v1.0.0']);
    });

    it('should return all version tags regardless of branch', async () => {
      const git = testGit(dir);
      // 'master' or 'main', as init.defaultBranch says
      const trunk = (await git.branch()).current;

      // Create v1.0.0 and v1.1.0 on the default branch
      await gm.tagVersion('1.0.0');
      await writeFile(join(dir, 'cardRoot', 'a.txt'), 'a');
      await gm.commit('change 1');
      await gm.tagVersion('1.1.0');

      // Branch off at v1.1.0
      await git.checkoutLocalBranch('maintenance');

      // Go back to the default branch and create v2.0.0
      await git.checkout(trunk);
      await writeFile(join(dir, 'cardRoot', 'b.txt'), 'b');
      await gm.commit('change 2');
      await gm.tagVersion('2.0.0');

      // Switch to maintenance branch — all tags are still visible
      await git.checkout('maintenance');

      const tags = await gm.listVersionTags();
      expect(tags).toEqual(['v2.0.0', 'v1.1.0', 'v1.0.0']);
    });

    it('should ignore non-version tags', async () => {
      const git = testGit(dir);
      await git.tag(['-a', 'release-1', '-m', 'not a version tag']);
      await gm.tagVersion('1.0.0');

      const tags = await gm.listVersionTags();
      expect(tags).toEqual(['v1.0.0']);
    });
  });

  describe('listRemoteVersionTags()', () => {
    it('lists releases and ignores prereleases and non-version tags', async () => {
      const git = testGit(dir);
      await gm.tagVersion('1.0.0');
      await git.tag(['-a', 'v1.1.0-rc.1', '-m', 'prerelease']);
      await git.tag(['-a', 'release-1', '-m', 'not a version tag']);
      await gm.tagVersion('1.1.0');

      expect(await GitManager.listRemoteVersionTags(dir)).toEqual([
        '1.1.0',
        '1.0.0',
      ]);
    });
  });

  describe('deleteTag()', () => {
    it('should delete an existing version tag', async () => {
      await gm.tagVersion('1.0.0');

      const before = await gm.listVersionTags();
      expect(before).toContain('v1.0.0');

      await gm.deleteTag('1.0.0');

      const after = await gm.listVersionTags();
      expect(after).not.toContain('v1.0.0');
    });

    it('should throw when tag does not exist', async () => {
      await expect(gm.deleteTag('9.9.9')).rejects.toThrow();
    });
  });

  describe('hasUncommittedChanges()', () => {
    it('should return false on a clean working tree', async () => {
      const dirty = await gm.hasUncommittedChanges();
      expect(dirty).toBe(false);
    });

    it('should return true when there are unstaged changes', async () => {
      await writeFile(join(dir, 'cardRoot', 'dirty.txt'), 'uncommitted');

      const dirty = await gm.hasUncommittedChanges();
      expect(dirty).toBe(true);
    });

    it('should return true when there are staged but uncommitted changes', async () => {
      await writeFile(join(dir, 'cardRoot', 'staged.txt'), 'staged');
      const git = testGit(dir);
      await git.add('cardRoot/staged.txt');

      const dirty = await gm.hasUncommittedChanges();
      expect(dirty).toBe(true);
    });

    it('should ignore untracked files outside project directories', async () => {
      // Create a file outside cardRoot and .cards
      await writeFile(join(dir, 'random-notes.txt'), 'not a project file');

      const dirty = await gm.hasUncommittedChanges();
      expect(dirty).toBe(false);
    });

    it('should leave the index as it is, so that it takes no lock on it', async () => {
      // A file whose time changed and its content did not: a git status
      // that may write the index would refresh it there
      const file = join(dir, '.cards', 'local', 'cardsConfig.json');
      const later = new Date(Date.now() + 60_000);
      await utimes(file, later, later);
      const index = join(dir, '.git', 'index');
      const before = await readFile(index);

      expect(await gm.hasUncommittedChanges()).toBe(false);
      expect(await readFile(index)).toEqual(before);
    });
  });
  describe('push()', () => {
    it('pushes the branch and sets its upstream', async () => {
      // Covers the argument list itself, which carries `-u` and `--progress`
      // alongside the refspec. `origin` is a bare repo on disk, so no network.
      const origin = await mkdtemp(join(tmpdir(), 'git-manager-origin-'));
      try {
        await simpleGit(origin).init(true);
        await gm.setRemoteUrl(origin);

        await gm.push({ remote: 'origin' });

        const local = await testGit(dir).revparse(['HEAD']);
        expect(await simpleGit(origin).revparse(['HEAD'])).toBe(local);
        const branch = (await testGit(dir).branch()).current;
        expect(
          (
            await testGit(dir).revparse(['--abbrev-ref', `${branch}@{u}`])
          ).trim(),
        ).toBe(`origin/${branch}`);
      } finally {
        await removeFolder(origin);
      }
    });
  });

  describe('pushBranch()', { timeout: 30_000 }, () => {
    let origin: string;
    let remote: ReturnType<typeof simpleGit>;

    beforeEach(async () => {
      origin = await mkdtemp(join(tmpdir(), 'git-manager-origin-'));
      await simpleGit(origin).init(true);
      remote = simpleGit(origin);
      await gm.setRemoteUrl(origin);
    });

    afterEach(async () => {
      await removeFolder(origin);
    });

    it('pushes a branch that is not checked out, setting no upstream', async () => {
      const git = testGit(dir);
      await git.raw(['branch', 'changes']);

      await gm.pushBranch('changes', { forceWithLease: '' });

      expect((await remote.revparse(['changes'])).trim()).toBe(
        (await git.revparse(['changes'])).trim(),
      );
      expect(
        await git.raw(['config', '--get-regexp', '^branch\\.']).catch(() => ''),
      ).toBe('');
      // '' means the remote branch must not exist yet
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'file');
      await gm.commit('File');
      await git.raw(['branch', '-f', 'changes']);
      await expect(
        gm.pushBranch('changes', { forceWithLease: '' }),
      ).rejects.toThrow();
    });

    it('pushes a rewritten branch only when the lease holds', async () => {
      const git = testGit(dir);
      await git.raw(['branch', 'changes']);
      const base = (await git.revparse(['changes'])).trim();
      await git.checkout('changes');
      await writeFile(join(dir, 'cardRoot', 'one.txt'), 'one');
      const pushed = (await gm.commit('One'))!;
      await gm.pushBranch('changes');
      expect((await remote.revparse(['changes'])).trim()).toBe(pushed);

      // Rewrite the branch: the same base, another commit
      await gm.resetKeep(base);
      // The reset took the folder away with its only file
      await mkdir(join(dir, 'cardRoot'));
      await writeFile(join(dir, 'cardRoot', 'two.txt'), 'two');
      const rewritten = (await gm.commit('Two'))!;

      await expect(gm.pushBranch('changes')).rejects.toThrow();
      await expect(
        gm.pushBranch('changes', { forceWithLease: base }),
      ).rejects.toThrow();
      expect((await remote.revparse(['changes'])).trim()).toBe(pushed);

      await gm.pushBranch('changes', { forceWithLease: pushed });
      expect((await remote.revparse(['changes'])).trim()).toBe(rewritten);
    });

    it('leases on where the branch was when it was last pushed', async () => {
      const git = testGit(dir);
      await git.raw(['branch', 'changes']);
      const base = (await git.revparse(['changes'])).trim();
      await git.checkout('changes');
      await writeFile(join(dir, 'cardRoot', 'one.txt'), 'one');
      await gm.commit('One');
      // Not on the remote yet
      await gm.pushBranch('changes', { forceWithLease: true });

      await gm.resetKeep(base);
      await mkdir(join(dir, 'cardRoot'));
      await writeFile(join(dir, 'cardRoot', 'two.txt'), 'two');
      const rewritten = (await gm.commit('Two'))!;
      await gm.pushBranch('changes', { forceWithLease: true });
      expect((await remote.revparse(['changes'])).trim()).toBe(rewritten);

      // Someone else moved the remote branch
      await remote.raw(['update-ref', 'refs/heads/changes', base]);
      await writeFile(join(dir, 'cardRoot', 'three.txt'), 'three');
      await gm.commit('Three');
      await expect(
        gm.pushBranch('changes', { forceWithLease: true }),
      ).rejects.toThrow();
      expect((await remote.revparse(['changes'])).trim()).toBe(base);
    });
  });
});
