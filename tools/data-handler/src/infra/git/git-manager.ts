// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import semver from 'semver';
import { createGit, gitTimeout } from './git-config.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { stripTagPrefix, versionToTag } from '../../shared/utils/version.js';
import type { CommitIdentity } from '../tx/tx-record.js';

// Whitespace and control characters, so a value can't add lines or trailers.
const LINE_BREAKING = /[\s\p{Cc}]+/gu;

export class GitManager {
  private git: ReturnType<typeof createGit>;
  private logger = getChildLogger({ module: 'GitManager' });
  // Set when a commit failed with an index it could not save: the index
  // then holds the write, so a rollback cannot restore what came before.
  private indexHoldsWrite = false;

  constructor(projectPath: string) {
    this.git = createGit({
      baseDir: projectPath,
      timeout: gitTimeout(),
      config: ['user.name=Cyberismo Bot', 'user.email=bot@cyberismo.com'],
    });
  }

  /** Ensure the project is a git repo. Idempotent. */
  async initialize(author?: { name: string; email: string }): Promise<void> {
    const isRepo = await this.git.checkIsRepo();
    if (!isRepo) {
      await this.git.init();
      // Initial commit so rollback has a baseline
      await this.git.add('.');
      const commitOpts: Record<string, string | null> = {
        '--allow-empty': null,
      };
      if (author) {
        commitOpts['--author'] = `${author.name} <${author.email}>`;
      }
      await this.git.commit('Initial commit', undefined, commitOpts);
      this.logger.info('New repo created with baseline commit');
    } else {
      this.logger.debug('Repo already exists');
    }
  }

  /**
   * Commit current changes (cardRoot + .cards).
   * @param message Commit message.
   * @param identity Author; unset lets git resolve it.
   * @param trailers Git trailers, each value put on one line.
   * @returns the commit's full SHA; undefined when there was nothing to commit.
   */
  async commit(
    message: string = 'Autocommit',
    identity?: CommitIdentity,
    trailers: Record<string, string> = {},
  ): Promise<string | undefined> {
    // A failed commit must leave the index as it found it, so a rollback
    // restores the files from it. Unmerged entries can't be saved; a commit
    // that fails then leaves the write staged.
    const index = await this.git
      .raw(['write-tree'])
      .then((tree) => tree.trim())
      .catch(() => undefined);
    try {
      if (!(await this.stageAndCommit(message, identity, trailers))) {
        return undefined;
      }
    } catch (error) {
      if (!index) this.indexHoldsWrite = true;
      if (index) {
        try {
          await this.git.raw(['read-tree', index]);
        } catch (restoreError) {
          // The commit's own error is the one its caller needs.
          this.logger.error({ error: restoreError }, 'Restoring index failed');
        }
      }
      throw error;
    }
    // Outside the restore: the commit holds the write, so the index must too.
    // simple-git reports an abbreviated SHA.
    return (await this.git.revparse(['HEAD'])).trim();
  }

  /** @returns whether a commit was made. */
  private async stageAndCommit(
    message: string,
    identity: CommitIdentity | undefined,
    trailers: Record<string, string>,
  ): Promise<boolean> {
    // Stage only the directories we care about
    this.logger.debug('Staging changes');
    await this.git.add(['cardRoot', '.cards']);

    // Check if there's anything to commit. Not status().staged: it leaves
    // out renames, so a write that only moved files would go uncommitted.
    const staged = (await this.git.diff(['--cached', '--name-only']))
      .split('\n')
      .filter((line) => line !== '');
    if (staged.length === 0) {
      this.logger.debug('Nothing to commit, skipping');
      return false;
    }

    this.logger.info(
      { message, stagedFiles: staged.length },
      'Committing changes',
    );
    const commitOpts: Record<string, string> = {};
    if (identity) {
      commitOpts['--author'] = `${identity.name} <${identity.email}>`;
    }
    const trailerBlock = Object.entries(trailers)
      .map(([key, value]) => [key, value.replace(LINE_BREAKING, ' ').trim()])
      .filter(([, value]) => value !== '')
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
    // simple-git passes each array item as its own -m (i.e. paragraph)
    const fullMessage = trailerBlock ? [message, trailerBlock] : message;
    await this.git.commit(fullMessage, undefined, commitOpts);
    return true;
  }

  /**
   * Rollback: restore cardRoot and .cards to the index, which holds what was
   * committed or staged before the failed write.
   * @returns whether both were restored; a failure is logged, not thrown.
   */
  async rollback(): Promise<boolean> {
    this.logger.info('Rollback starting');
    try {
      // A path git tracks nothing under would fail the checkout.
      const tracked: string[] = [];
      for (const path of ['cardRoot', '.cards']) {
        if ((await this.git.raw(['ls-files', '--', path])).trim() !== '') {
          tracked.push(path);
        }
      }
      if (tracked.length > 0) {
        await this.git.checkout(['--', ...tracked]);
      }
      // With no commit, files that were never staged are the project's own
      // files, not the write's; cleaning would delete them.
      if (!(await this.hasCommit())) {
        this.logger.warn('No commit yet; new files of the write are kept');
        return false;
      }
      // Remove new untracked files created during the failed write
      await this.git.clean('f', ['-d', 'cardRoot', '.cards']);
      if (this.indexHoldsWrite) {
        this.indexHoldsWrite = false;
        this.logger.warn('The index held the failed write; it was kept');
        return false;
      }
    } catch (error) {
      this.logger.error({ error }, 'Rollback failed');
      return false;
    }
    this.logger.info('Rollback completed');
    return true;
  }

  private async hasCommit(): Promise<boolean> {
    // With -q, git prints nothing and simple-git doesn't throw when HEAD is
    // unborn.
    const head = await this.git.raw(['rev-parse', '--verify', '-q', 'HEAD']);
    return head.trim() !== '';
  }

  /** List all version tags (v*) sorted by version descending. */
  async listVersionTags(): Promise<string[]> {
    const result = await this.git.tags(['--list', 'v*', '--sort=-v:refname']);
    return result.all;
  }

  /**
   * Create an annotated tag from a clean version string.
   * @param version Clean semver string (e.g. "1.2.3")
   * @param message Optional tag message (defaults to the tag name)
   */
  async tagVersion(version: string, message?: string): Promise<void> {
    const tag = versionToTag(version);
    this.logger.info({ tag }, 'Creating tag');
    await this.git.tag(['-a', tag, '-m', message ?? tag]);
  }

  /** Delete a local version tag. */
  async deleteTag(version: string): Promise<void> {
    const tag = versionToTag(version);
    this.logger.info({ tag }, 'Deleting tag');
    await this.git.tag(['-d', tag]);
  }

  /** Check if the working tree has uncommitted changes in project directories (staged or unstaged). */
  async hasUncommittedChanges(): Promise<boolean> {
    const status = await this.git.status(['--', 'cardRoot', '.cards']);
    return !status.isClean();
  }

  /** Check whether the project directory is a git repository. */
  async isRepo(): Promise<boolean> {
    try {
      return await this.git.checkIsRepo();
    } catch {
      return false;
    }
  }

  static readonly DEFAULT_REMOTE = 'origin';

  /** Get the URL of a named remote. Returns null if the remote does not exist or the directory is not a git repo. */
  async getRemoteUrl(
    remoteName: string = GitManager.DEFAULT_REMOTE,
  ): Promise<string | null> {
    return this.remoteRef(remoteName, 'push');
  }

  /**
   * Get the fetch URL of a named remote, the one `setRemoteUrl` changes.
   * Returns null if the remote does not exist or the directory is not a git repo.
   */
  async getRemoteFetchUrl(
    remoteName: string = GitManager.DEFAULT_REMOTE,
  ): Promise<string | null> {
    return this.remoteRef(remoteName, 'fetch');
  }

  private async remoteRef(
    remoteName: string,
    ref: 'fetch' | 'push',
  ): Promise<string | null> {
    try {
      const remotes = await this.git.getRemotes(true);
      const remote = remotes.find((r) => r.name === remoteName);
      return remote?.refs?.[ref] ?? null;
    } catch {
      return null;
    }
  }

  /** Set (or add) the URL of a named remote. Throws if the directory is not a git repo. */
  async setRemoteUrl(
    url: string,
    remoteName: string = GitManager.DEFAULT_REMOTE,
  ): Promise<void> {
    if (!(await this.isRepo())) {
      throw new Error(
        'Cannot set remote URL: directory is not a git repository',
      );
    }
    const remotes = await this.git.getRemotes(true);
    const exists = remotes.some((r) => r.name === remoteName);
    if (exists) {
      await this.git.remote(['set-url', remoteName, url]);
    } else {
      await this.git.addRemote(remoteName, url);
    }
    this.logger.info({ remoteName, url }, 'Remote URL updated');
  }

  /** Remove a named remote. Does nothing if there is no such remote. */
  async removeRemote(
    remoteName: string = GitManager.DEFAULT_REMOTE,
  ): Promise<void> {
    const remotes = await this.git.getRemotes();
    if (remotes.some((r) => r.name === remoteName)) {
      await this.git.removeRemote(remoteName);
      this.logger.info({ remoteName }, 'Remote removed');
    }
  }

  /**
   * Push current branch and optionally tags to remote.
   *
   * Failures are deliberately not interpreted here. A missing remote, an
   * unreachable host and a remote that has moved on independently all surface
   * as the git error, which says more than anything this could add, and says
   * it without matching on git's message text.
   *
   * @param options `remote` to push to, and whether to carry tags along.
   */
  async push(options: { tags?: boolean; remote: string }): Promise<void> {
    const { remote } = options;
    const branch = (await this.git.branch()).current;
    if (!branch) {
      // Otherwise the push runs as `git push -u <remote> ''`.
      throw new Error('Cannot push: no branch is checked out');
    }
    // Debug, not info: with autopush this runs once per card edit.
    this.logger.debug({ remote, branch }, 'Pushing to remote');
    // `--progress` because git suppresses transfer progress when stderr is not
    // a terminal, which it never is under the server. Without it a large push
    // is silent for its whole upload and the idle timeout cannot tell it apart
    // from a stalled connection.
    const args = ['-u', '--progress', remote, branch];
    if (options?.tags) {
      args.push('--follow-tags');
    }
    await this.git.push(args);
  }

  /**
   * List available version tags from a remote repository.
   * Does not require a local repo — queries the remote directly.
   * @param remoteUrl Git remote URL to query
   * @returns Release versions (no prereleases) sorted descending (e.g. ["2.1.0", "1.0.0"])
   */
  static async listRemoteVersionTags(remoteUrl: string): Promise<string[]> {
    const git = createGit({ timeout: gitTimeout() });
    const output = await git.listRemote(['--tags', '--refs', remoteUrl]);
    if (!output.trim()) {
      return [];
    }
    const versions: string[] = [];
    for (const line of output.trim().split('\n')) {
      const match = line.match(/refs\/tags\/(.+)$/);
      if (!match) continue;
      const version = stripTagPrefix(match[1]);
      // Prereleases are not supported; no caller should see them.
      if (semver.valid(version) && semver.prerelease(version) === null) {
        versions.push(version);
      }
    }
    return versions.sort(semver.rcompare);
  }
}
