// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  CloneProjectResult,
  CommitIdentity,
  CreateProjectParams,
  CreateProjectResult,
  ProjectSummary,
} from '@cyberismo/model';
import type { ChangeSets } from '../changesets/change-sets.js';
import type { Workspace } from '../workspace.js';

/**
 * What `open` opens: the project itself ('main'), the changeset the actor
 * works in ('active'; the project when there is none), or a changeset by
 * its id.
 */
export type OpenTarget = 'main' | 'active' | (string & {});

/** How `open` opens a project. */
export interface OpenOptions {
  /** Default 'main'. */
  target?: OpenTarget;
}

/**
 * A set of projects, each opened by its prefix. Handles it gives are the
 * actor's; the directory holds what they work on and disposes it.
 *
 * A wrapper of a directory must forward `options` of `open`, `changeSets`,
 * `closeChangeSets` and `dispose`: they are optional, so the compiler does
 * not say when one is dropped.
 */
export interface ProjectDirectory {
  /** The projects in the directory. */
  list(): Promise<ProjectSummary[]>;

  /**
   * The actor's handle over the project with `prefix`, or over one of its
   * changesets.
   * @param identity Git author of the actor's commits; unset lets git
   *   resolve it.
   * @param options.target What to open; the project itself by default.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws ChangeSetNotFoundError if the target names no changeset of the
   *   project.
   * @throws ChangeSetClosedError if the changeset was merged or discarded.
   * @throws ChangeSetsUnavailableError if the target names a changeset and
   *   the project cannot have changesets.
   */
  open(
    prefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
    options?: OpenOptions,
  ): Promise<Workspace>;

  /**
   * The actor's handle over the changesets of the project with `prefix`.
   * Absent: this directory has no changesets.
   * @returns undefined when this project cannot have them: it failed to
   *   load, it is not in a git repository of its own with a commit, or git
   *   is too old. The answer is kept until the project is reopened or read
   *   again. The folder for changeset worktrees is created only when the
   *   first one is checked out.
   * @throws ProjectNotFoundError if the directory has no such project.
   */
  changeSets?(
    prefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
  ): Promise<ChangeSets | undefined>;

  /**
   * Closes the checkouts of the open changesets of the project with
   * `prefix`, once their reads and writes have ended; the next use opens
   * them again. Call it before the project's files are replaced from
   * outside, then `replace`. Absent: this directory has no changesets.
   * @throws ProjectNotFoundError if the directory has no such project.
   */
  closeChangeSets?(prefix: string): Promise<void>;

  /**
   * Creates a project in the directory as the actor, as `createProject` does.
   * @throws ProjectExistsError if the directory has a project `params.prefix`,
   *   or a renamed project has its folder.
   */
  create(
    params: CreateProjectParams,
    actor: ActorRef,
    identity?: CommitIdentity,
  ): Promise<CreateProjectResult>;

  /**
   * Clones the repository at `url` into the directory and adds the projects
   * in it whose prefixes the directory does not have yet.
   */
  clone(url: string): Promise<CloneProjectResult>;

  /**
   * Changes the prefix of the project with `prefix` to `newPrefix`, as the
   * actor; the directory has it under `newPrefix` from then on.
   * @param options.force Rename even though a version has been published.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws ProjectExistsError if the directory has a project `newPrefix`.
   */
  rename(
    prefix: string,
    newPrefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
    options?: { force?: boolean },
  ): Promise<void>;

  /**
   * Reopens the project with `prefix` from its files; handles over the old
   * checkout are refused from then on. The old checkout is let go of before
   * the files are reopened, and an `open` of the project meanwhile waits for
   * the reopen. If the reopen fails, `open` fails until a replace succeeds.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws the reopen's error if the project fails to reopen.
   */
  replace(prefix: string): Promise<void>;

  /**
   * Lets go of what the directory holds: the checkouts of its changesets,
   * then those of its projects, once their reads and writes have ended.
   * Handles over them are refused from then on. Absent: the directory holds
   * nothing to let go of.
   */
  dispose?(): Promise<void>;
}
