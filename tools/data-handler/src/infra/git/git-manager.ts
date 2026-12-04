// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import semver from 'semver';
import { BOT_IDENTITY, createGit, gitTimeout } from './git-config.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { stripTagPrefix, versionToTag } from '../../shared/utils/version.js';
import type { CommitIdentity } from '../tx/tx-record.js';

// Whitespace and control characters, so a value can't add lines or trailers.
const LINE_BREAKING = /[\s\p{Cc}]+/gu;

export class GitManager {
  private git: ReturnType<typeof createGit>;
  private logger = getChildLogger({ module: 'GitManager' });

  constructor(projectPath: string) {
    this.git = createGit({
      baseDir: projectPath,
      timeout: gitTimeout(),
      config: BOT_IDENTITY,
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
   * @param options authorDate: when the change was made, if not now, e.g.
   *   for a change that is made again on a newer commit.
   * @returns the commit's full SHA; undefined when there was nothing to commit.
   */
  async commit(
    message: string = 'Autocommit',
    identity?: CommitIdentity,
    trailers: Record<string, string> = {},
    options: { authorDate?: Date } = {},
  ): Promise<string | undefined> {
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
      return undefined;
    }

    this.logger.info(
      { message, stagedFiles: staged.length },
      'Committing changes',
    );
    const commitOpts: Record<string, string> = {};
    if (identity) {
      commitOpts['--author'] = `${identity.name} <${identity.email}>`;
    }
    if (options.authorDate) {
      commitOpts['--date'] = options.authorDate.toISOString();
    }
    const trailerBlock = Object.entries(trailers)
      .map(([key, value]) => [key, value.replace(LINE_BREAKING, ' ').trim()])
      .filter(([, value]) => value !== '')
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
    // simple-git passes each array item as its own -m (i.e. paragraph)
    const fullMessage = trailerBlock ? [message, trailerBlock] : message;
    await this.git.commit(fullMessage, undefined, commitOpts);
    // simple-git reports an abbreviated SHA.
    return (await this.git.revparse(['HEAD'])).trim();
  }

  /** Rollback: restore cardRoot and .cards to last committed state. */
  async rollback(): Promise<void> {
    this.logger.info('Rollback starting');
    // Restore modified tracked files (ignore errors if paths have no tracked content)
    try {
      await this.git.checkout(['--', 'cardRoot', '.cards']);
    } catch {
      this.logger.debug('No tracked files to restore');
    }
    // Remove new untracked files created during the failed write
    await this.git.clean('f', ['-d', 'cardRoot', '.cards']);
    this.logger.info('Rollback completed');
  }

  /**
   * Move the checked-out branch to a commit and make the working tree match
   * it. Local changes to files that the move does not touch are kept; the
   * reset is refused if it would overwrite one.
   * @param ref Commit to move to.
   */
  async resetKeep(ref: string): Promise<void> {
    this.logger.info({ ref }, 'Resetting');
    await this.git.raw(['reset', '--keep', ref]);
  }

  /**
   * Move the checked-out branch forward to a commit that contains it, and
   * update the working tree to match. Refused, with nothing changed, when the
   * branch has commits that the target does not have, or when a local change
   * would be overwritten.
   * @param ref Commit to move to.
   * @returns the commit the branch now points at.
   */
  async fastForward(ref: string): Promise<string> {
    this.logger.info({ ref }, 'Fast-forwarding');
    await this.git.raw(['merge', '--ff-only', '--no-stat', ref]);
    return (await this.git.revparse(['HEAD'])).trim();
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
    try {
      const remotes = await this.git.getRemotes(true);
      const remote = remotes.find((r) => r.name === remoteName);
      return remote?.refs?.push ?? null;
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
