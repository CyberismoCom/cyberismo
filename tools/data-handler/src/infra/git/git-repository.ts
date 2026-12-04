// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { realpath } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import semver from 'semver';
import {
  BOT_IDENTITY,
  CONTENT_PATHS,
  createGit,
  gitTimeout,
  gitWithInput,
  pathInRepo,
} from './git-config.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';

/**
 * Oldest git that changesets work with: 'worktree list --porcelain -z' came
 * in 2.36.
 */
export const MIN_GIT_VERSION = '2.36.0';

/** A git worktree of the repository. */
export interface WorktreeInfo {
  /** Folder of the worktree, in the platform's own form. */
  path: string;
  /** Commit checked out. */
  head: string;
  /** Branch checked out, without 'refs/heads/'; unset when detached. */
  branch?: string;
}

/** A ref and the object it points at. */
export interface RefInfo {
  /** Full ref name, e.g. 'refs/heads/main'. */
  ref: string;
  oid: string;
}

/**
 * The repository a project sits in, as a whole: where the project is in it,
 * its worktrees, branches and other refs. Each worktree checks out a branch
 * of its own into a folder of its own, and shares the history, refs and git
 * folder of the repository.
 */
export class GitRepository {
  private git: ReturnType<typeof createGit>;
  private logger = getChildLogger({ module: 'GitRepository' });

  /**
   * @param projectPath Project folder: the repository root, or a folder in
   *   it, or the same folder in a worktree of it.
   */
  constructor(private readonly projectPath: string) {
    this.git = createGit({
      baseDir: projectPath,
      timeout: gitTimeout(),
      config: BOT_IDENTITY,
    });
  }

  /**
   * Path of the project folder inside its repository: '' when the project is
   * the repository root. A worktree holds the project at the same path.
   */
  async pathInRepo(): Promise<string> {
    return pathInRepo(this.git);
  }

  /**
   * The repository's shared git folder: the same for every worktree. Links
   * are resolved, so the path can be compared and used as a key.
   */
  async commonDir(): Promise<string> {
    const dir = (await this.git.revparse(['--git-common-dir'])).trim();
    return realpath(resolvePath(this.projectPath, dir));
  }

  /**
   * Whether the repository ignores any of the project's content folders, that
   * is, the project only sits inside someone else's repository. Throws if
   * the project is not in a git repository at all.
   */
  async isIgnored(): Promise<boolean> {
    // Prints the ignored paths. Exits 1 without a message when none is
    // ignored, which simple-git does not treat as a failure; fails with a
    // message outside a repository.
    const output = await this.git.raw([
      'check-ignore',
      '--',
      ...CONTENT_PATHS,
      // Not printed for '.cards' when only this is ignored
      '.cards/local',
    ]);
    return output.trim() !== '';
  }

  /**
   * The folder of the repository, or of the worktree, that the project is
   * in. Links are resolved, so the path can be compared.
   */
  async showToplevel(): Promise<string> {
    const top = (await this.git.revparse(['--show-toplevel'])).trim();
    return realpath(resolvePath(top));
  }

  /**
   * Branch checked out where the project is.
   * @returns the branch without 'refs/heads/'; undefined when HEAD is
   *   detached.
   */
  async currentBranch(): Promise<string | undefined> {
    // Exits 1 without a message when detached
    const ref = (
      await this.git.raw(['symbolic-ref', '--quiet', 'HEAD'])
    ).trim();
    return ref.startsWith('refs/heads/')
      ? ref.slice('refs/heads/'.length)
      : undefined;
  }

  /**
   * Check out a branch into a new worktree. A project in a subfolder of the
   * repository is at the same subfolder of the worktree.
   *
   * With `only`, the worktree checks out that folder alone (a cone-mode
   * sparse checkout), and the files around it are left out. Git then sets
   * `extensions.worktreeConfig` in the repository's shared config, so that
   * the sparse settings are the worktree's own; the main worktree keeps
   * every file. A sparse worktree that fails to check out is removed again;
   * the branch is kept, also when this call created it.
   * @param path Folder for the worktree; must not exist or must be empty.
   * @param branch Branch to check out.
   * @param startPoint Commit to create the branch at; omit to check out an
   *   existing branch. A branch that exists already is not replaced.
   * @param only Folder of the repository, with '/' between folders, to check
   *   out alone; omit, or give '', to check out every file.
   */
  async addWorktree(
    path: string,
    branch: string,
    startPoint?: string,
    only?: string,
  ): Promise<void> {
    this.logger.info({ path, branch, startPoint, only }, 'Adding worktree');
    const target = startPoint
      ? ['-b', branch, '--end-of-options', path, startPoint]
      : ['--end-of-options', path, branch];
    if (!only) {
      await this.git.raw(['worktree', 'add', ...target]);
      return;
    }
    await this.git.raw(['worktree', 'add', '--no-checkout', ...target]);
    try {
      const worktree = createGit({ baseDir: path, timeout: gitTimeout() });
      await worktree.raw(['sparse-checkout', 'set', '--cone', '--', only]);
      // The worktree was added without its files; this checks out the
      // folder alone.
      await worktree.raw(['checkout']);
    } catch (error) {
      await this.removeFailedWorktree(path);
      throw error;
    }
  }

  // Removes a worktree whose checkout failed. A failure here is logged:
  // the checkout's error is the one to report.
  private async removeFailedWorktree(path: string) {
    try {
      await this.removeWorktree(path, true);
    } catch (error) {
      this.logger.error(
        { error, path },
        'Could not remove a worktree that failed to check out',
      );
    }
  }

  /**
   * Remove a worktree and its folder. The branch is kept.
   * @param path Folder of the worktree.
   * @param force Also remove a worktree with uncommitted changes.
   */
  async removeWorktree(path: string, force = false): Promise<void> {
    this.logger.info({ path, force }, 'Removing worktree');
    await this.git.raw([
      'worktree',
      'remove',
      ...(force ? ['--force'] : []),
      '--end-of-options',
      path,
    ]);
  }

  /** Worktrees of the repository, the main one first. */
  async listWorktrees(): Promise<WorktreeInfo[]> {
    const output = await this.git.raw([
      'worktree',
      'list',
      '--porcelain',
      '-z',
    ]);
    // Attributes are separated by NUL, worktrees by an empty attribute
    const worktrees: WorktreeInfo[] = [];
    let current: Partial<WorktreeInfo> = {};
    for (const field of output.split('\0')) {
      if (field === '') {
        if (current.path && current.head) {
          worktrees.push(current as WorktreeInfo);
        }
        current = {};
        continue;
      }
      const space = field.indexOf(' ');
      const key = space < 0 ? field : field.slice(0, space);
      const value = space < 0 ? '' : field.slice(space + 1);
      // Git writes '/' on every platform: use the platform's own form
      if (key === 'worktree') current.path = resolvePath(value);
      else if (key === 'HEAD') current.head = value;
      else if (key === 'branch')
        current.branch = value.replace(/^refs\/heads\//, '');
    }
    return worktrees;
  }

  /** Forget worktrees whose folders are gone. */
  async pruneWorktrees(): Promise<void> {
    await this.git.raw(['worktree', 'prune']);
  }

  /**
   * Delete a local branch. A branch checked out in a worktree is not deleted.
   * @param branch Branch to delete.
   * @param force Also delete a branch that is not merged.
   */
  async deleteBranch(branch: string, force = false): Promise<void> {
    this.logger.info({ branch, force }, 'Deleting branch');
    await this.git.raw(['branch', force ? '-D' : '-d', '--', branch]);
  }

  /**
   * Point a ref at a commit, creating the ref if needed. The ref is only
   * moved if it still points where the caller expects.
   * @param ref Full ref name, e.g. 'refs/cyberismo/archive/x'.
   * @param target Commit to point at.
   * @param expected Commit the ref must point at now; '' means the ref must
   *   not exist. Omit to move the ref wherever it points.
   * @param reflog Keep a reflog of the ref, with this message for the
   *   move: refs outside 'refs/heads' have none otherwise.
   */
  async updateRef(
    ref: string,
    target: string,
    expected?: string,
    reflog?: string,
  ): Promise<void> {
    this.logger.debug({ ref, target, expected }, 'Updating ref');
    await this.git.raw([
      'update-ref',
      ...(reflog === undefined ? [] : ['--create-reflog', '-m', reflog]),
      '--end-of-options',
      ref,
      target,
      ...(expected === undefined ? [] : [expected]),
    ]);
  }

  /**
   * Delete a ref. Deleting a ref that does not exist does nothing.
   * @param ref Full ref name.
   * @param expected Commit the ref must point at now; omit to delete it
   *   wherever it points.
   */
  async deleteRef(ref: string, expected?: string): Promise<void> {
    this.logger.debug({ ref, expected }, 'Deleting ref');
    await this.git.raw([
      'update-ref',
      '-d',
      '--end-of-options',
      ref,
      ...(expected === undefined ? [] : [expected]),
    ]);
  }

  /**
   * Refs under a prefix, sorted by name.
   * @param prefix Start of the full ref names, ending at a slash, e.g.
   *   'refs/heads/cyberismo/changesets/'.
   */
  async listRefs(prefix: string): Promise<RefInfo[]> {
    const output = await this.git.raw([
      'for-each-ref',
      '--format=%(objectname) %(refname)',
      '--end-of-options',
      prefix,
    ]);
    return output
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const space = line.indexOf(' ');
        return { oid: line.slice(0, space), ref: line.slice(space + 1) };
      });
  }

  /**
   * Store bytes in the repository as a blob, as they are, without the
   * conversions that git applies to files. Nothing refers to the blob, so
   * git may prune it after 'gc.pruneExpire' (two weeks by default) unless a
   * ref or a commit comes to hold it.
   * @param bytes Content to store.
   * @returns the blob's object id.
   */
  async writeBlob(bytes: Buffer): Promise<string> {
    const output = await gitWithInput(
      this.projectPath,
      ['hash-object', '-w', '--no-filters', '--stdin'],
      bytes,
    );
    return output.toString('utf-8').trim();
  }

  /** The installed git's version, e.g. '2.54.0'. */
  static async gitVersion(): Promise<string> {
    const output = await createGit({ timeout: gitTimeout() }).raw([
      '--version',
    ]);
    // 'git version 2.39.5 (Apple Git-154)', 'git version 2.45.1.windows.1'
    return semver.coerce(output)?.version ?? '0.0.0';
  }

  /**
   * Whether a git version is at least MIN_GIT_VERSION.
   * @param version Version such as '2.36.0'.
   */
  static isSupportedVersion(version: string): boolean {
    return semver.gte(semver.coerce(version) ?? '0.0.0', MIN_GIT_VERSION);
  }
}
