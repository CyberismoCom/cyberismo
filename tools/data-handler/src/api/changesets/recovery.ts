// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import type {
  ChangeSetRecord,
  ChangeSetStore,
} from '../../infra/changesets/store.js';
import { GitHistory, isObjectId } from '../../infra/git/git-history.js';
import { GitManager } from '../../infra/git/git-manager.js';
import { GitRepository } from '../../infra/git/git-repository.js';
import { SYSTEM_FRAME } from '../../infra/tx/tx-record.js';
import { pathExists } from '../../shared/utils/file-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { announceReload, finishRebuild } from './rebuild.js';

const logger = () => getChildLogger({ module: 'recovery' });

/**
 * Ref that keeps what the worktree of a changeset had that its HEAD did
 * not, when a recovery put the worktree back on its branch: edits made by
 * hand, and files a rebuild cut short had half made. Its reflog keeps
 * those of earlier recoveries.
 * @param id The changeset.
 */
export function recoveredRef(id: string): string {
  return `refs/cyberismo/changesets/${id}/recovered`;
}

/**
 * Puts the worktree of a changeset back on its branch, dropping what the
 * project in it has that its HEAD does not. That is saved under the
 * recovered ref first: files a rebuild half made cannot be told apart from
 * edits made by hand, so both are kept; where they are is logged. A
 * recovery never puts a worktree back on its branch in any other way.
 * @param git Git of the project's folder in the worktree.
 * @param path The project's folder in the worktree.
 * @param record The changeset's record.
 */
export async function putBackOnBranch(
  git: GitManager,
  path: string,
  record: ChangeSetRecord,
): Promise<void> {
  const commit = await git.saveEdits(
    `Edits in the worktree of changeset ${record.id}, saved when it was recovered`,
  );
  if (commit) {
    const ref = recoveredRef(record.id);
    await new GitRepository(path).updateRef(
      ref,
      commit,
      undefined,
      'Recover the worktree',
    );
    logger().warn(
      { id: record.id, ref, commit },
      'Saved the edits in the worktree of a changeset before putting it back on its branch',
    );
  }
  await git.forceCheckout(record.branch);
}

/** What a recovery of a changeset works on. */
export interface RecoveryContext {
  store: ChangeSetStore;
  /** The project's repository. */
  repository: GitRepository;
  /** Path of the project in its repository; '' at its root. */
  pathInRepo: string;
  /** Folder of the changeset's worktree, where it is or where it goes. */
  worktree: string;
  /** The changeset's checkout, if it is open. */
  checkout?: Checkout;
  /**
   * Makes the folder for worktrees ready before a worktree is checked out
   * in it.
   * @throws ChangeSetsUnavailableError if the folder cannot be used.
   */
  makeDir(): Promise<void>;
}

/**
 * Checks a changeset's worktree out again from its branch if its folder
 * is gone.
 * @returns the worktree's folder.
 */
export async function ensureWorktree(
  context: Pick<
    RecoveryContext,
    'repository' | 'pathInRepo' | 'worktree' | 'makeDir'
  >,
  record: ChangeSetRecord,
): Promise<string> {
  const { repository, pathInRepo, worktree } = context;
  if (!pathExists(worktree)) {
    await context.makeDir();
    await repository.pruneWorktrees();
    await repository.addWorktree(
      worktree,
      record.branch,
      undefined,
      pathInRepo,
    );
  }
  return worktree;
}

/**
 * Recovers a rebuild of a changeset that was cut short, by a crash or by a
 * stop that failed. A worktree whose folder is gone is checked out again
 * first. When the branch moved to the rebuilt head (every commit after the
 * commit rebuilt onto has its step), the rebuild is finished. Otherwise the
 * worktree is put back on the branch, which never moved, and the step files
 * of the commits the rebuild made are removed. What the worktree had that
 * its HEAD did not is saved under the recovered ref before the worktree is
 * put back on the branch. An open checkout is read again, its listeners
 * are told so, and writes to it are let in. Call holding the store's turn,
 * while no rebuild of the changeset runs.
 * @param record The changeset's record.
 * @returns 'updated' when the rebuild was finished, 'stopped' when it was
 *   undone; undefined when no rebuild was cut short.
 */
export async function recoverRebuild(
  context: RecoveryContext,
  record: ChangeSetRecord,
): Promise<'updated' | 'stopped' | undefined> {
  const { store, checkout } = context;
  const journal = await store.rebuild(record.id);
  if (!journal) {
    return undefined;
  }
  const path = join(await ensureWorktree(context, record), context.pathInRepo);
  const history = new GitHistory(path);
  const git = new GitManager(path);
  const head = await history.resolveRef(record.branch);
  const moved =
    isObjectId(journal.oldHead ?? '') &&
    isObjectId(journal.onto ?? '') &&
    head !== journal.oldHead &&
    (await history.isAncestor(journal.onto, head)) &&
    (await everyStepFiled(store, record.id, history, journal.onto, head));
  logger().warn(
    { id: record.id, finish: moved },
    'Recovering a rebuild of a changeset that was cut short',
  );
  const recover = async () => {
    if (moved) {
      if ((await new GitRepository(path).currentBranch()) !== record.branch) {
        await putBackOnBranch(git, path, record);
      }
      await finishRebuild(store, path, record.id, journal);
    } else {
      await putBackOnBranch(git, path, record);
      await store
        .journal(record.id)
        .prune(await history.commits(record.base, head));
      await store.removeRebuild(record.id);
    }
  };
  if (!checkout || checkout.disposed) {
    await recover();
  } else {
    await checkout.lock.exclusive(async () => {
      await recover();
      await checkout.reload();
    });
    // Nothing holds the changeset now: the rebuild that did has ended
    const binding = checkout.changeSet;
    if (binding) {
      binding.rebuilding = false;
      binding.gate = undefined;
    }
    // This also pushes a finished rebuild; a checkout pushes as it opens
    await announceReload(checkout, SYSTEM_FRAME);
  }
  return moved ? 'updated' : 'stopped';
}

// Whether every commit after `from`, up to `to`, has its step file.
async function everyStepFiled(
  store: ChangeSetStore,
  id: string,
  history: GitHistory,
  from: string,
  to: string,
): Promise<boolean> {
  const journal = store.journal(id);
  for (const commit of await history.commits(from, to)) {
    if (!(await journal.step(commit))) {
      return false;
    }
  }
  return true;
}
