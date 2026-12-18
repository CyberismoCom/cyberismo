// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  CloneProjectResult,
  CreateProjectParams,
  CreateProjectResult,
  ProjectSummary,
} from '@cyberismo/model';
import type { CommitIdentity } from '../../infra/tx/tx-record.js';
import type { Workspace } from '../workspace.js';
import type { Permits } from '../authorization.js';
import type { CardSearch } from './card-search.js';

/**
 * A set of projects, each opened by its prefix. Handles it gives are the
 * actor's, checked against the permits they were opened with; the directory
 * holds what they work on and disposes it.
 */
export interface ProjectDirectory {
  /** Card search across the projects the caller may read. */
  readonly search: CardSearch;

  /**
   * The projects in the directory that the caller may read.
   * @param permitsFor The host's policy for the caller per project; only
   *   the projects it lets the caller read ('project.read') are listed.
   */
  list(permitsFor: (prefix: string) => Permits): Promise<ProjectSummary[]>;

  /**
   * The actor's handle over the project with `prefix`.
   * @param permits The host's policy for the actor on this project; every
   *   operation through the handle is checked against it. They must allow
   *   something in the project: reading it, or writing its cards or its
   *   configuration.
   * @param identity Git author of the actor's commits; unset lets git
   *   resolve it.
   * @throws ProjectNotFoundError if the directory has no such project, or
   *   `permits` allow nothing in it: the same error, so a caller learns
   *   nothing of projects it may not use.
   */
  open(
    prefix: string,
    actor: ActorRef,
    permits: Permits,
    identity?: CommitIdentity,
  ): Promise<Workspace>;

  /**
   * The system's handle over the project with `prefix`, for work no user
   * started: exports, event feeds, validation. It may only read.
   * @throws ProjectNotFoundError if the directory has no such project.
   */
  openAsSystem(prefix: string): Promise<Workspace>;

  /**
   * Creates a project in the directory as the actor, as `createProject` does.
   * @param permits The host's policy for the actor; needs 'projects.create'.
   * @throws ActionDeniedError if `permits` do not allow it.
   * @throws ProjectExistsError if the directory has a project `params.prefix`,
   *   or a renamed project has its folder.
   */
  create(
    params: CreateProjectParams,
    actor: ActorRef,
    permits: Permits,
    identity?: CommitIdentity,
  ): Promise<CreateProjectResult>;

  /**
   * Clones the repository at `url` into the directory and adds the projects
   * in it whose prefixes the directory does not have yet.
   * @param permits The host's policy for the caller; needs 'projects.create'.
   * @throws ActionDeniedError if `permits` do not allow it.
   */
  clone(url: string, permits: Permits): Promise<CloneProjectResult>;

  /**
   * Changes the prefix of the project with `prefix` to `newPrefix`, as the
   * actor; the directory has it under `newPrefix` from then on.
   * @param permits The host's policy for the actor on the project; needs
   *   'configuration.write'.
   * @param options.force Rename even though a version has been published.
   * @throws ActionDeniedError if `permits` do not allow it.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws ProjectExistsError if the directory has a project `newPrefix`.
   */
  rename(
    prefix: string,
    newPrefix: string,
    actor: ActorRef,
    permits: Permits,
    identity?: CommitIdentity,
    options?: { force?: boolean },
  ): Promise<void>;

  /**
   * Reopens the project with `prefix` from its files; handles over the old
   * checkout are refused from then on. It is the host's own upkeep, and needs
   * no action. The old checkout is let go of before
   * the files are reopened, and an `open` of the project meanwhile waits for
   * the reopen. If the reopen fails, `open` fails until a replace succeeds.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws the reopen's error if the project fails to reopen.
   */
  replace(prefix: string): Promise<void>;

  /**
   * Releases what the directory holds open besides its projects: its search
   * cache. A later search opens it again.
   */
  close(): Promise<void>;
}
