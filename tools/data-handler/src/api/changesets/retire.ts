// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeSetRecord,
  ChangeSetStore,
} from '../../infra/changesets/store.js';
import type { GitHistory } from '../../infra/git/git-history.js';
import type { GitRepository } from '../../infra/git/git-repository.js';

/**
 * Ref that keeps the work of a closed changeset after its branch is gone.
 * @param record The closed changeset.
 */
export function archiveRef(record: ChangeSetRecord): string {
  return `refs/cyberismo/changesets/${record.status}/${record.id}`;
}

/**
 * Ref that keeps the head a changeset had before its last rebuild.
 * @param id The changeset.
 */
export function previousRef(id: string): string {
  return `refs/cyberismo/changesets/${id}/previous`;
}

/** What closing a changeset works on. */
export interface RetireContext {
  store: ChangeSetStore;
  repository: GitRepository;
  history: GitHistory;
  /** Closes the changeset's checkout, if it is open. */
  evict(id: string): Promise<void>;
  /** Folder of the changeset's worktree, if git has one. */
  registeredWorktree(id: string): Promise<string | undefined>;
}

/**
 * Closes a changeset for good. The closed record is saved first: should the
 * rest be cut short, a clean-up finishes it from the record. The work stays
 * recoverable from the archive ref.
 * @param closed The changeset's record, closed: merged or discarded.
 */
export async function retire(
  context: RetireContext,
  closed: ChangeSetRecord,
): Promise<void> {
  await context.store.saveRecord(closed);
  await finishClosing(context, closed);
}

/**
 * Takes away what a closed changeset left: the actors' choice of it, its
 * checkout, its worktree and its branch, keeping its work under the
 * archive ref. Every step can be repeated. The branch of a changeset with a
 * rebuild under way, or cut short, is kept: the rebuild's recovery needs it.
 * @param record The closed changeset's record.
 */
export async function finishClosing(
  context: RetireContext,
  record: ChangeSetRecord,
): Promise<void> {
  const { store, repository, history } = context;
  // Whoever worked in it is back in the project
  const active = await store.active();
  const left = Object.fromEntries(
    Object.entries(active).filter(([, id]) => id !== record.id),
  );
  if (Object.keys(left).length !== Object.keys(active).length) {
    await store.saveActive(left);
  }
  const head = await history
    .resolveRef(`refs/heads/${record.branch}`)
    .catch(() => undefined);
  if (head) {
    await repository.updateRef(archiveRef(record), head);
  }
  await context.evict(record.id);
  await repository.pruneWorktrees();
  const worktree = await context.registeredWorktree(record.id);
  if (worktree) {
    await repository.removeWorktree(worktree, true);
  }
  if (head && !store.hasRebuild(record.id)) {
    await repository.deleteBranch(record.branch, true);
  }
  await repository.deleteRef(previousRef(record.id));
}
