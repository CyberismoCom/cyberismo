// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ChangeSetActivity } from '@cyberismo/model';
import type { StepJournal } from '../../infra/changesets/step-journal.js';

/**
 * What ties a checkout to a changeset. A bound checkout always commits its
 * writes, records each public write call as an op and files the ops of
 * each write as a step in the journal.
 */
export interface ChangeSetBinding {
  readonly id: string;
  readonly journal: StepJournal;
  /**
   * Set while an update, revert, merge or discard holds the changeset:
   * writes without the token are refused.
   */
  gate?: { token: symbol; doing: ChangeSetActivity };
  /** Set while a rebuild has the worktree on a detached HEAD. */
  rebuilding: boolean;
}
