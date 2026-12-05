// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  CardDiff,
  ChangeList,
  ChangeSetInfo,
  ChangeSetLifecycleEvent,
  CommitIdentity,
  MergeCheck,
  MergeResult,
  QuestionId,
  RevertPlan,
  StopChoice,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSetManager } from './manager.js';
import type { ChangedAttachment } from './review.js';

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
   * What a changeset changes compared with its base, open or closed: its
   * changed configuration first, then its changed cards by path. Each card
   * has its kind (created, modified, moved or deleted), its changed fields,
   * links and attachments, the changes made to it with their actor and
   * time, its review state, and whether the project transitioned it after
   * the base, so that an update would ask about it. The counts of each kind
   * and state come with the list: show those, so that every view agrees.
   * The notices of the last update, and of the reverts after it, say what
   * the changes did differently when they were made again; each card has
   * those about it. The next update replaces them.
   * @throws ChangeSetNotFoundError
   */
  public changes(id: string): Promise<ChangeList> {
    return this.manager.changes(id);
  }

  /**
   * One changed card of a changeset at its base and at its head: its
   * change, its metadata, its content line by line, its attachments as
   * object ids, and its history of changes and review marks.
   * @throws ChangeSetNotFoundError
   * @throws CardUnchangedError if the changeset does not change the card.
   */
  public cardDiff(id: string, cardKey: string): Promise<CardDiff> {
    return this.manager.cardDiff(id, cardKey);
  }

  /**
   * An attachment of a changed card, by an object id that its card diff
   * gives: the attachment as it was at the base, or as it is at the head,
   * with its name and its media type. Any other object id is refused, so
   * that nothing else of the repository can be read through it.
   * @throws ChangeSetNotFoundError
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws AttachmentNotFoundError if the card diff has no attachment with
   *   that object id.
   */
  public attachment(
    id: string,
    cardKey: string,
    oid: string,
  ): Promise<ChangedAttachment> {
    return this.manager.attachment(id, cardKey, oid);
  }

  /**
   * Marks a changed card reviewed as it is now, or takes the mark back. When
   * the card changes again, the mark lapses: the card shows as changed after
   * review until it is marked again.
   * @param options.fingerprint The card change's fingerprint as the
   *   reviewer saw it, so that a card changed meanwhile is not marked
   *   reviewed in a state nobody saw. Pass it when a person marks the card.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws ReviewStaleError if the card changed after the fingerprint.
   */
  public markReviewed(
    id: string,
    cardKey: string,
    reviewed: boolean,
    options: { fingerprint?: string } = {},
  ): Promise<void> {
    return this.manager.markReviewed(
      this.actor,
      id,
      cardKey,
      reviewed,
      options.fingerprint,
    );
  }

  /**
   * Plans the revert of one card: the changes made to it that the revert
   * drops, the later changes that build on them and go too, and the other
   * cards it undoes. Pass its planId to revert.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws CardRevertError if the card changed only through a change made
   *   to another card: revert that card.
   */
  public revertPlan(id: string, cardKey: string): Promise<RevertPlan> {
    return this.manager.revertPlan(id, cardKey);
  }

  /**
   * Reverts one card as planned: makes the changeset again on its base
   * without the changes the plan drops, so the card is as it was at the
   * base, whatever was done to it. A change that cannot be made without
   * them stops the revert with a question, skip only; call again with the
   * answers. The card's review mark is taken away.
   * @param options.planId The plan's id; a plan made before a later write
   *   is refused.
   * @param options.decisions Answers to the questions, by question id.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has changes not made
   *   through Cyberismo; see dropUnrecorded.
   * @throws RevertPlanStaleError if the changeset changed after the plan.
   */
  public revert(
    id: string,
    cardKey: string,
    options: { planId: string; decisions?: Record<QuestionId, StopChoice> },
  ): Promise<UpdateResult> {
    return this.manager.revert(
      this.actor,
      id,
      cardKey,
      options.planId,
      options.decisions ?? {},
    );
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
   * Drops what a recovery after a crash saved of the worktree of a
   * changeset, open or closed: the `recoveredEdits` of its info. Read them
   * from git first if they are needed. Dropping what is not there does
   * nothing.
   * @throws ChangeSetNotFoundError
   */
  public dropRecoveredEdits(id: string): Promise<void> {
    return this.manager.dropRecoveredEdits(id);
  }

  /**
   * Merges a changeset into the project, as the actor: the project gets the
   * changeset's commits, with their original authors and times, and no
   * merge commit. Writes under way on the changeset are merged; later ones
   * are refused as busy until the merge ends. The changeset is closed
   * after; its work stays under `refs/cyberismo/changesets/merged/<id>`.
   * Cards not reviewed do not stop a merge, nor do policy checks that fail:
   * those that fail only with the changeset are returned as warnings.
   * mergeCheck tells beforehand which of the refusals below would apply.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has changes not made
   *   through Cyberismo; see dropUnrecorded.
   * @throws ChangeSetBehindError ('changeset-behind') if the project changed
   *   after the last update, or the changeset is on an older schema: update
   *   the changeset first.
   * @throws ChangeSetProjectEditedError ('project-uncommitted') if the
   *   project commits its writes and has changes made by hand that are not
   *   committed: commit or undo them first.
   * @throws ChangeSetInvalidError ('changeset-invalid') if the changeset
   *   adds validation errors to the project.
   * @throws ChangeSetLogicError ('changeset-logic-failed') if the logic
   *   programs fail with the changeset's changes.
   * @throws ChangeSetMergeUndoError ('merge-undo-failed') if the merge
   *   failed after the project moved, and the project could not be moved
   *   back.
   */
  public merge(id: string): Promise<MergeResult> {
    return this.manager.merge(this.actor, this.identity, id);
  }

  /**
   * Tells, without merging, what a merge would meet now: every cause that
   * would refuse it, in the order a merge meets them, each with the code
   * of the error it would throw, and the policy checks it would warn of.
   * A merge checks the same way, and throws the first cause. The
   * changeset's content is validated and its logic run only when nothing
   * holds it and it has no changes not made through Cyberismo; the result
   * is kept while neither the changeset nor the project moves. Nothing is
   * committed: when the project does not commit its writes, its changes
   * that are not committed count as the project moving on, since a merge
   * commits them first.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public mergeCheck(id: string): Promise<MergeCheck> {
    return this.manager.mergeCheck(id);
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
 * through on a project that is read-only. mergeCheck may open a
 * changeset's checkout, which puts its worktree back on its branch, and
 * files a step that a failed write left pending, as any open would.
 */
export const CHANGESET_READ_METHODS = [
  'list',
  'get',
  'active',
  'changes',
  'cardDiff',
  'attachment',
  'revertPlan',
  'mergeCheck',
  'subscribe',
] as const satisfies readonly (keyof ChangeSets)[];
