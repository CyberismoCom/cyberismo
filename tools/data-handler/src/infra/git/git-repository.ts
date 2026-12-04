// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { realpath } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';
import { BOT_IDENTITY, createGit, gitTimeout } from './git-config.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';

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
    const prefix = (await this.git.revparse(['--show-prefix'])).trim();
    return prefix.replace(/\/$/, '');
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
   * Whether the repository ignores the project's content, that is, the
   * project only sits inside someone else's repository.
   */
  async isIgnored(): Promise<boolean> {
    // Prints the path when ignored; exits 1 without a message when not
    const output = await this.git
      .raw(['check-ignore', 'cardRoot'])
      .catch(() => '');
    return output.trim() !== '';
  }

  /**
   * Check out a branch into a new worktree.
   * @param path Folder for the worktree; must not exist or must be empty.
   * @param branch Branch to check out.
   * @param startPoint Commit to create the branch at; omit to check out an
   *   existing branch. A branch that exists already is not replaced.
   * @param only Repository-relative folder to check out alone (a sparse
   *   checkout), such as the project folder; '' or omitted checks out every
   *   file.
   */
  async addWorktree(
    path: string,
    branch: string,
    startPoint?: string,
    only?: string,
  ): Promise<void> {
    this.logger.info({ path, branch, startPoint, only }, 'Adding worktree');
    const target = startPoint
      ? ['-b', branch, path, startPoint]
      : [path, branch];
    if (!only) {
      await this.git.raw(['worktree', 'add', ...target]);
      return;
    }
    await this.git.raw(['worktree', 'add', '--no-checkout', ...target]);
    // The sparse settings are the worktree's own: the main checkout keeps
    // every file
    const worktree = createGit({ baseDir: path, timeout: gitTimeout() });
    await worktree.raw(['sparse-checkout', 'set', '--cone', '--', only]);
    await worktree.raw(['checkout']);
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
   */
  async updateRef(
    ref: string,
    target: string,
    expected?: string,
  ): Promise<void> {
    this.logger.debug({ ref, target, expected }, 'Updating ref');
    await this.git.raw([
      'update-ref',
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

  /** The installed git's version, e.g. '2.54.0'. */
  static async gitVersion(): Promise<string> {
    const output = await createGit({ timeout: gitTimeout() }).raw([
      '--version',
    ]);
    return output.match(/(\d+\.\d+\.\d+)/)?.[1] ?? '0.0.0';
  }
}
