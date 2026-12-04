// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  ChangeSetInfo,
  ChangeSetLifecycleEvent,
  CommitIdentity,
  QuestionId,
  StopChoice,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSetManager } from './manager.js';

/**
 * One actor's handle over the changesets of a project: a changeset is
 * started from the project, worked in apart from it, and closed. What it
 * does is the actor's. It holds no state of its own; open a changeset with
 * the directory's `open(prefix, actor, identity, { target })`.
 */
export class ChangeSets {
  /**
   * @internal
   * @param manager The project's changesets.
   * @param actor Who acts through the handle.
   * @param identity Git author of the actor's commits; unset lets git
   *   resolve it.
   */
  constructor(
    private readonly manager: ChangeSetManager,
    public readonly actor: ActorRef,
    public readonly identity?: CommitIdentity,
  ) {}

  /**
   * The changesets of the project, oldest first.
   * @param options.includeClosed Also list merged and discarded ones.
   */
  public list(options?: { includeClosed?: boolean }): Promise<ChangeSetInfo[]> {
    return this.manager.list(this.actor, options?.includeClosed ?? false);
  }

  /**
   * One changeset, open or closed.
   * @throws ChangeSetNotFoundError if the project has no such changeset.
   */
  public get(id: string): Promise<ChangeSetInfo> {
    return this.manager.get(this.actor, id);
  }

  /**
   * Starts a changeset from the project's last commit. When the project
   * does not commit its writes, its changes that are not committed are
   * committed first, as the system.
   * @param title What the changeset is for.
   * @param options.activate Also make it the one the actor works in.
   * @throws DHValidationError if the title is empty.
   * @throws WorkspaceDisposedError if the project was closed.
   */
  public start(
    title: string,
    options?: { activate?: boolean },
  ): Promise<ChangeSetInfo> {
    return this.manager.start(this.actor, title, options?.activate ?? false);
  }

  /**
   * The changeset the actor works in, which the target 'active' opens. A
   * user and their agents share one; a connector or the system always
   * works in the project.
   * @returns undefined when the actor works in the project.
   */
  public active(): Promise<ChangeSetInfo | undefined> {
    return this.manager.active(this.actor);
  }

  /**
   * Makes an open changeset the one the actor works in. Anyone's will do.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public activate(id: string): Promise<void> {
    return this.manager.activate(this.actor, id);
  }

  /** Has the actor work in the project again. */
  public deactivate(): Promise<void> {
    return this.manager.deactivate(this.actor);
  }

  /**
   * Updates a changeset with what the project has now: makes its changes
   * again on the project's last commit. When the project does not commit
   * its writes, its changes that are not committed are committed first, as
   * the system. A change the project made too that conflicts with the
   * changeset's stops the update: every question of the round is returned
   * at once, in the order of the changeset's history, and the changeset is
   * left as it was. Call again with the answers. The answers are kept, and
   * hold for later calls while the project has the same value, until
   * cancelUpdate forgets them: call it when the user does not go on.
   * Writes to the changeset are refused as busy while it updates.
   * @param id The changeset.
   * @param options.decisions Answers to the questions, by question id.
   * @returns 'up-to-date', 'updated' with a report, 'stopped' with the
   *   questions, or 'failed' with why.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has changes not made
   *   through Cyberismo; see dropUnrecorded.
   */
  public update(
    id: string,
    options?: { decisions?: Record<QuestionId, StopChoice> },
  ): Promise<UpdateResult> {
    return this.manager.update(this.actor, id, options?.decisions ?? {});
  }

  /**
   * Cancels an update that stopped with questions, forgetting the answers
   * given so far. The changeset is as it was before the update.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public cancelUpdate(id: string): Promise<void> {
    return this.manager.cancelUpdate(this.actor, id);
  }

  /**
   * Drops the changes of a changeset not made through Cyberismo: edits in
   * its worktree, and commits on its branch that no step records. They
   * block an update; the error that refused it lists them.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   */
  public dropUnrecorded(id: string): Promise<void> {
    return this.manager.dropUnrecorded(this.actor, id);
  }

  /**
   * Closes a changeset without merging it. Its work stays recoverable from
   * git, under `refs/cyberismo/changesets/discarded/<id>`.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   */
  public discard(id: string): Promise<void> {
    return this.manager.discard(this.actor, id);
  }

  /**
   * Calls `listener` with each lifecycle event of the project's changesets,
   * whoever caused it.
   * @returns a function that removes the listener.
   */
  public subscribe(
    listener: (event: ChangeSetLifecycleEvent) => void,
  ): () => void {
    return this.manager.subscribe(listener);
  }
}

/**
 * The methods of ChangeSets that do not write: a wrapper may let them
 * through on a project that is read-only.
 */
export const CHANGESET_READ_METHODS = [
  'list',
  'get',
  'active',
  'subscribe',
] as const satisfies readonly (keyof ChangeSets)[];
