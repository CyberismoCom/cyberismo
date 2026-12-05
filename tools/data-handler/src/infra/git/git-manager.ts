// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import semver from 'semver';
import type { CommitIdentity } from '@cyberismo/model';
import {
  BOT_IDENTITY,
  CONTENT_PATHS,
  createGit,
  gitTimeout,
  gitWithInput,
  pathInRepo,
} from './git-config.js';
import { GitRepository } from './git-repository.js';
import { utcOffset } from '../../shared/utils/clock.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { stripTagPrefix, versionToTag } from '../../shared/utils/version.js';

// Whitespace and control characters, so a value can't add lines or trailers.
const LINE_BREAKING = /[\s\p{Cc}]+/gu;

// How often a fast-forward is tried while another git process holds the
// index, and how long it waits before the first retry, in milliseconds;
// each wait is longer than the one before.
const FAST_FORWARD_TRIES = 5;
const FAST_FORWARD_WAIT_MS = 100;

// A time as git's internal date: epoch seconds and the offset at that time
// in the given time zone, so that git shows it as it shows a date it takes
// from the clock there.
function gitDate(date: Date, timeZone: string): string {
  const offset = utcOffset(date, timeZone);
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
  const seconds = Math.floor(date.getTime() / 1000);
  return `@${seconds} ${offset < 0 ? '-' : '+'}${hours}${minutes}`;
}

export class GitManager {
  private git: ReturnType<typeof createGit>;
  // Git for a status that changes nothing: it takes no lock on the index,
  // so that a commit that runs meanwhile does not fail on that lock
  private reader?: ReturnType<typeof createGit>;
  private logger = getChildLogger({ module: 'GitManager' });

  constructor(private readonly projectPath: string) {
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
   * Commit current changes (cardRoot + .cards). Only these are committed:
   * changes that something else staged outside them stay staged.
   * @param message Commit message.
   * @param identity Author; unset lets git resolve it.
   * @param trailers Git trailers, each value put on one line.
   * @param options authorDate: when the change was made, if not now, e.g.
   *   for a change that is made again on a newer commit, and the IANA time
   *   zone (or offset) it is shown in.
   * @returns the commit's full SHA; undefined when there was nothing to commit.
   *   Throws, with nothing staged, while a merge or cherry-pick is in progress.
   */
  async commit(
    message: string = 'Autocommit',
    identity?: CommitIdentity,
    trailers: Record<string, string> = {},
    options: { authorDate?: { at: Date; timeZone: string } } = {},
  ): Promise<string | undefined> {
    // Git refuses to commit only some paths while either is in progress.
    // Checked before staging, so that rollback() restores the files from an
    // index that does not hold the write.
    for (const [ref, operation] of [
      ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ]) {
      // Exits 1 without a message when the ref does not exist
      const pending = await this.git.raw(['rev-parse', '-q', '--verify', ref]);
      if (pending.trim() !== '') {
        throw new Error(
          `Cannot commit: a ${operation} is in progress in the repository. Finish or abort it first.`,
        );
      }
    }
    // Stage only the directories we care about
    this.logger.debug('Staging changes');
    await this.git.add(CONTENT_PATHS);

    // Check if there's anything to commit. Not status().staged: it leaves
    // out renames, so a write that only moved files would go uncommitted.
    const staged = (
      await this.git.raw([
        'diff',
        '--cached',
        '--name-only',
        '-z',
        '--relative',
        '--',
        ...CONTENT_PATHS,
      ])
    )
      .split('\0')
      .filter((line) => line !== '');
    if (staged.length === 0) {
      this.logger.debug('Nothing to commit, skipping');
      return undefined;
    }

    this.logger.info(
      { message, stagedFiles: staged.length },
      'Committing changes',
    );
    const args = ['commit', '-m', message];
    const trailerBlock = Object.entries(trailers)
      .map(([key, value]) => [key, value.replace(LINE_BREAKING, ' ').trim()])
      .filter(([, value]) => value !== '')
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
    if (trailerBlock) {
      // Each -m is a paragraph: trailers are the last one
      args.push('-m', trailerBlock);
    }
    if (identity) {
      args.push(`--author=${identity.name} <${identity.email}>`);
    }
    if (options.authorDate) {
      const { at, timeZone } = options.authorDate;
      args.push(`--date=${gitDate(at, timeZone)}`);
    }
    // With paths, git commits those paths alone and leaves the rest of the
    // index as it is. Each path must name something git knows, so only those
    // with changes are given.
    const paths = CONTENT_PATHS.filter((path) =>
      staged.some((file) => file.startsWith(`${path}/`)),
    );
    await this.git.raw([...args, '--', ...paths]);
    return (await this.git.revparse(['HEAD'])).trim();
  }

  /** Rollback: restore cardRoot and .cards to last committed state. */
  async rollback(): Promise<void> {
    this.logger.info('Rollback starting');
    // Restore modified tracked files (ignore errors if paths have no tracked content)
    try {
      await this.git.checkout(['--', ...CONTENT_PATHS]);
    } catch {
      this.logger.debug('No tracked files to restore');
    }
    // Remove new untracked files created during the failed write
    await this.git.clean('f', ['-d', ...CONTENT_PATHS]);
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
    await this.git.raw(['reset', '--keep', '--end-of-options', ref, '--']);
  }

  /**
   * Move the checked-out branch forward to a commit that contains it, and
   * update the working tree to match. Refused, with nothing changed, when the
   * branch has commits that the target does not have, or when a local change
   * would be overwritten. While another git process holds the index, the
   * move is tried again a few times, a little later each time.
   * @param ref Commit to move to.
   * @returns the commit the branch now points at.
   */
  async fastForward(ref: string): Promise<string> {
    this.logger.info({ ref }, 'Fast-forwarding');
    for (let tries = 1; ; tries++) {
      try {
        await this.git.raw([
          'merge',
          '--ff-only',
          '--no-stat',
          '--end-of-options',
          ref,
        ]);
        return (await this.git.revparse(['HEAD'])).trim();
      } catch (error) {
        const locked =
          error instanceof Error && error.message.includes('index.lock');
        if (!locked || tries >= FAST_FORWARD_TRIES) {
          throw error;
        }
        await sleep(FAST_FORWARD_WAIT_MS * tries);
      }
    }
  }

  /**
   * Check out a commit without a branch (a detached HEAD), so that commits
   * made next move no branch. Refused, with nothing changed, when a local
   * change would be overwritten.
   * @param ref Commit to check out.
   */
  async checkoutDetached(ref: string): Promise<void> {
    this.logger.info({ ref }, 'Checking out detached');
    await this.git.raw(['checkout', '--detach', '--end-of-options', ref, '--']);
  }

  /**
   * Point a branch at the commit checked out here, and check the branch out.
   * The files do not change. The branch is moved only from where the caller
   * expects it, so a branch that moved, or was deleted, in the meantime is
   * neither lost nor created again; nor is a branch that another worktree
   * has checked out moved under it.
   * @param branch Branch to move, without 'refs/heads/'.
   * @param expected Commit the branch must point at now.
   */
  async moveBranchHere(branch: string, expected: string): Promise<void> {
    const head = (await this.git.revparse(['HEAD'])).trim();
    this.logger.info({ branch, head, expected }, 'Moving branch here');
    const repository = new GitRepository(this.projectPath);
    if ((await repository.currentBranch()) === branch) {
      // A repeat call. listWorktrees() lists this worktree too, so the check
      // below would take a branch checked out here for one checked out
      // elsewhere.
      if (head === expected) {
        return;
      }
      throw new Error(
        `Cannot move branch '${branch}': it is checked out here, and not at '${expected}'`,
      );
    }
    const elsewhere = (await repository.listWorktrees()).some(
      (worktree) => worktree.branch === branch,
    );
    if (elsewhere) {
      throw new Error(
        `Cannot move branch '${branch}': it is checked out in another worktree`,
      );
    }
    await this.git.raw([
      'update-ref',
      '-m',
      'Move branch to a rebuilt head',
      '--end-of-options',
      `refs/heads/${branch}`,
      head,
      expected,
    ]);
    // The branch now points at HEAD: this only attaches HEAD to it
    await this.git.raw(['checkout', '--end-of-options', branch, '--']);
  }

  /**
   * Check out a branch, dropping every change to cardRoot and .cards that is
   * not committed, staged or not, and the commits made on a detached HEAD.
   * Changes outside the project are kept; the checkout is refused if one of
   * them would be overwritten, with the project's changes already dropped.
   * @param branch Branch to check out.
   */
  async forceCheckout(branch: string): Promise<void> {
    this.logger.info({ branch }, 'Checking out, dropping changes');
    // Not 'checkout -f': it would also drop changes outside the project
    await this.git.raw(['reset', '--quiet', '--', ...CONTENT_PATHS]);
    await this.rollback();
    await this.git.raw(['checkout', '--end-of-options', branch, '--']);
  }

  /**
   * Checks out a branch as forceCheckout does, but keeps the project's
   * files that differ from HEAD, or that git does not track, as they are:
   * each is written back as it was, or removed again, on top of the
   * branch. A change made by hand while the worktree was elsewhere is not
   * lost, and shows as a change not committed on the branch. Each file is
   * kept whole, as the worktree has it: for a file that the commits checked
   * out there also changed, the change on the branch holds theirs too.
   */
  async forceCheckoutKeepingEdits(branch: string): Promise<void> {
    const listed = async (args: string[]) =>
      (await this.git.raw([...args, '--', ...CONTENT_PATHS]))
        .split('\0')
        .filter((path) => path !== '');
    const files = [
      ...new Set([
        ...(await listed([
          'diff',
          '--name-only',
          '--no-renames',
          '--relative',
          '-z',
          'HEAD',
        ])),
        ...(await listed(['ls-files', '-z', '--others', '--exclude-standard'])),
      ]),
    ].sort();
    const kept = new Map<string, Buffer | null>();
    for (const file of files) {
      kept.set(
        file,
        await readFile(join(this.projectPath, file)).catch((error) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
          }
          throw error;
        }),
      );
    }
    await this.forceCheckout(branch);
    for (const [file, bytes] of kept) {
      const path = join(this.projectPath, file);
      if (bytes === null) {
        await rm(path, { force: true });
      } else {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
      }
    }
    if (files.length > 0) {
      this.logger.warn({ branch, files }, 'Kept changes made by hand');
    }
  }

  /**
   * Saves the project's files that differ from HEAD, or that git does not
   * track, in a commit whose parent is HEAD, as the worktree has them.
   * Neither the files nor the index change, and no ref points at the
   * commit: the caller keeps it. Files that git ignores are left out.
   * @param message Message of the commit.
   * @returns the commit; undefined when the project has no such files.
   */
  async saveEdits(message: string): Promise<string | undefined> {
    if (!(await this.hasUncommittedChanges())) {
      return undefined;
    }
    // An index of its own, so that the worktree's index is not touched
    const folder = await mkdtemp(join(tmpdir(), 'cyberismo-index-'));
    const env = { ...process.env, GIT_INDEX_FILE: join(folder, 'index') };
    const git = async (...args: string[]) =>
      (await gitWithInput(this.projectPath, args, '', env))
        .toString('utf-8')
        .trim();
    try {
      await git('read-tree', 'HEAD');
      await git('add', '--all', '--', ...CONTENT_PATHS);
      const tree = await git('write-tree');
      const commit = await git(
        ...BOT_IDENTITY.flatMap((setting) => ['-c', setting]),
        'commit-tree',
        '--no-gpg-sign',
        '-p',
        'HEAD',
        '-m',
        message,
        tree,
      );
      this.logger.info({ commit }, 'Saved the edits of the project');
      return commit;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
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
    return (await this.worktreeStatus()).dirty;
  }

  /**
   * The branch checked out, and whether cardRoot and .cards have changes
   * that are not committed, staged or not, from one git status.
   * @returns the branch, without 'refs/heads/', unset on a detached HEAD;
   *   whether the project has uncommitted changes; and the files that have
   *   them, relative to the project, sorted.
   */
  async worktreeStatus(): Promise<{
    branch?: string;
    dirty: boolean;
    files: string[];
  }> {
    this.reader ??= createGit({
      baseDir: this.projectPath,
      timeout: gitTimeout(),
      config: BOT_IDENTITY,
      env: { GIT_OPTIONAL_LOCKS: '0' },
    });
    const status = await this.reader.status(['--', ...CONTENT_PATHS]);
    // Git gives the paths from the repository root
    const prefix = await pathInRepo(this.git);
    const files = status.files
      .map((file) => file.path)
      .map((path) =>
        prefix && path.startsWith(`${prefix}/`)
          ? path.slice(prefix.length + 1)
          : path,
      )
      .sort();
    return {
      branch: (!status.detached && status.current) || undefined,
      dirty: !status.isClean(),
      files: [...new Set(files)],
    };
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
   * Push a branch to the branch of the same name on a remote. The local
   * branch need not be checked out, and no upstream is set.
   * @param branch Branch to push, without 'refs/heads/'.
   * @param options `remote` to push to, 'origin' by default.
   *   `forceWithLease`: replace the remote branch even when the push is not
   *   a fast-forward, as long as the remote branch is at this commit; ''
   *   means it must not exist. `true` means where the remote-tracking
   *   branch says it was when last pushed or fetched, and that it must not
   *   exist when there is no remote-tracking branch. Without it, only a
   *   fast-forward is pushed.
   */
  async pushBranch(
    branch: string,
    options: { remote?: string; forceWithLease?: string | true } = {},
  ): Promise<void> {
    const remote = options.remote ?? GitManager.DEFAULT_REMOTE;
    const ref = `refs/heads/${branch}`;
    this.logger.debug({ remote, branch }, 'Pushing branch to remote');
    const lease =
      options.forceWithLease === undefined
        ? []
        : options.forceWithLease === true
          ? [`--force-with-lease=${ref}`]
          : [`--force-with-lease=${ref}:${options.forceWithLease}`];
    // '--progress' as in push()
    await this.git.raw([
      'push',
      '--progress',
      ...lease,
      '--end-of-options',
      remote,
      `${ref}:${ref}`,
    ]);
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
