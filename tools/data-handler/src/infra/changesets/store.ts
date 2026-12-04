// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import { ChangeSetNotFoundError } from '../../shared/exceptions/index.js';
import { StepJournal } from './step-journal.js';

// Eight characters from [a-z0-9]. Checked before any path is built from an
// id, so an id cannot reach outside its folder.
const CHANGESET_ID = /^[a-z0-9]{8}$/;

/**
 * The branch of a changeset.
 * @param id The changeset.
 * @returns the branch, without 'refs/heads/'.
 */
export function changeSetBranch(id: string): string {
  return `cyberismo/changesets/${id}`;
}

/** Whether `id` has the form of a changeset id. */
export function isChangeSetId(id: string): boolean {
  return CHANGESET_ID.test(id);
}

/**
 * The files that a project's changesets keep in the repository's shared git
 * folder, outside every worktree and never in history. Knows nothing of
 * projects beyond where their files are: the store is keyed by the
 * project's path in its repository, not by its prefix.
 */
export class ChangeSetStore {
  /**
   * @param root The project's folder in the store.
   */
  constructor(public readonly root: string) {}

  /**
   * The store of a project.
   * @param commonDir The repository's shared git folder.
   * @param pathInRepo Path of the project in the repository; '' for the
   *   repository root.
   */
  public static of(commonDir: string, pathInRepo: string): ChangeSetStore {
    return new ChangeSetStore(
      join(
        commonDir,
        'cyberismo',
        'projects',
        encodeURIComponent(pathInRepo || '/'),
      ),
    );
  }

  /**
   * Folder of one changeset.
   * @param id The changeset.
   * @throws ChangeSetNotFoundError if `id` is not a changeset id.
   */
  public changeSetDir(id: string): string {
    if (!isChangeSetId(id)) {
      throw new ChangeSetNotFoundError(id);
    }
    return join(this.root, 'changesets', id);
  }

  /**
   * The step files of one changeset.
   * @param id The changeset.
   * @throws ChangeSetNotFoundError if `id` is not a changeset id.
   */
  public journal(id: string): StepJournal {
    return new StepJournal(this.changeSetDir(id));
  }
}
