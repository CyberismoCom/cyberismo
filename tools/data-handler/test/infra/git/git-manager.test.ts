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
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simpleGit } from 'simple-git';

import { GitManager } from '../../../src/infra/git/git-manager.js';

/** Create a simpleGit instance with a test identity so tests work without global git config. */
function testGit(dir: string) {
  return simpleGit(dir, {
    config: ['user.name=Test', 'user.email=test@test.com'],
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
    await rm(dir, { recursive: true, force: true });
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

  describe('commit() with an author date', () => {
    it('records when the change was made', async () => {
      await writeFile(join(dir, 'cardRoot', 'file.txt'), 'content');
      await gm.commit(
        'Made earlier',
        { name: 'Test User', email: 'test@example.com' },
        {},
        { authorDate: new Date('2026-01-02T03:04:05Z') },
      );

      const dates = await testGit(dir).raw(['log', '-1', '--format=%at %ct']);
      const [authored, committed] = dates.trim().split(' ').map(Number);
      expect(authored).toBe(Date.parse('2026-01-02T03:04:05Z') / 1000);
      expect(committed).toBeGreaterThan(authored);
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
  });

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
        await rm(origin, { recursive: true, force: true });
      }
    });
  });
});
