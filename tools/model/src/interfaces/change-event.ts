// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ActorRef } from './actor.js';

/**
 * Why a change event was published. 'rename', 'failed-write' and 'update'
 * come with a 'project.reloaded' change: everything may have changed. A
 * 'merge' lists what it brought into the project, as a 'direct' write does.
 */
export type ChangeCause =
  'direct' | 'rename' | 'failed-write' | 'update' | 'merge';

/** The workspace of a project that an event is about: main or a changeset. */
export type WorkspaceRef = 'main' | { changeSet: string };

/** One thing a write changed. Carries keys and names, never content. */
export type Change =
  | { kind: 'card.updated' | 'card.removed'; key: string }
  | { kind: 'resource.changed'; name: string }
  | { kind: 'module.changed'; name: string }
  | { kind: 'settings.changed' }
  | { kind: 'project.reloaded' };

/** What one write transaction changed in a workspace, and who made it. */
export interface ChangeEvent {
  /** Prefix of the project. */
  project: string;
  workspace: WorkspaceRef;
  /** Identifies one opening of the workspace; revisions restart with it. */
  epoch: string;
  revision: number;
  /** Full SHA of the write's commit, when it made one. */
  commit?: string;
  actor: ActorRef;
  cause: ChangeCause;
  /** Id of the changeset that a merge brought in. */
  changeSet?: string;
  /** ISO 8601 time of publishing. */
  at: string;
  changes: Change[];
}
