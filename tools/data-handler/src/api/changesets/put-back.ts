// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ChangeSetRecord } from '../../infra/changesets/store.js';
import type { GitManager } from '../../infra/git/git-manager.js';
import { GitRepository } from '../../infra/git/git-repository.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';

const logger = () => getChildLogger({ module: 'put-back' });

/**
 * Ref that keeps what the worktree of a changeset had that its HEAD did
 * not, when the worktree was put back on its branch by a recovery, or by a
 * rebuild that stopped while it migrated the worktree: edits made by hand,
 * and files the rebuild had half made. Its reflog keeps those of earlier
 * times.
 * @param id The changeset.
 */
export function recoveredRef(id: string): string {
  return `refs/cyberismo/changesets/${id}/recovered`;
}

/**
 * Puts the worktree of a changeset back on its branch, dropping what the
 * project in it has that its HEAD does not. That is saved under the
 * recovered ref first: files a rebuild half made cannot be told apart from
 * edits made by hand, so both are kept; where they are is logged. Only a
 * drop that a user asks for drops such files without saving them.
 * @param git Git of the project's folder in the worktree.
 * @param path The project's folder in the worktree.
 * @param record The changeset.
 */
export async function putBackOnBranch(
  git: GitManager,
  path: string,
  record: Pick<ChangeSetRecord, 'id' | 'branch'>,
): Promise<void> {
  const commit = await git.saveEdits(
    `Edits in the worktree of changeset ${record.id}, saved when it was put back on its branch`,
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
