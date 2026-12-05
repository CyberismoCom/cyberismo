// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ErrorObject } from 'ajv';
import type {
  ChangeSetActivity,
  ChangeSetStatus,
  ErrorCode,
  UnrecordedEdits,
} from '@cyberismo/model';

/**
 * An error the edges (HTTP, CLI) map by its 'code'. 'details' is wire-safe
 * context for the response body.
 */
export abstract class DomainError extends Error {
  abstract readonly code: ErrorCode;
  public details?: Record<string, unknown>;
}

export class DHValidationError extends DomainError {
  readonly code = 'validation';
  public errors?: ErrorObject[];
  constructor(message: string, errors?: ErrorObject[]) {
    super(message);
    this.name = 'DHValidationError';
    this.errors = errors;
  }
}

export class SchemaNotFound extends DomainError {
  readonly code = 'schema-not-found';
  constructor(message: string) {
    super(message);
    this.name = 'SchemaNotFound';
  }
}

/** A module request that cannot be served. */
export class ModuleRequestError extends DomainError {
  readonly code = 'module-request';
  constructor(
    message: string,
    /** Redacted git text for CLI users; never for API responses. */
    public readonly detail?: string,
  ) {
    super(message);
    this.name = 'ModuleRequestError';
  }
}

/** The project's modules changed while a module operation was fetching. */
export class ModuleConflictError extends DomainError {
  readonly code = 'conflict';
  constructor() {
    super(
      "The project's modules changed while this operation was fetching; run it again",
    );
    this.name = 'ModuleConflictError';
  }
}

/** Git errors quote the remote URL, which may carry credentials. */
export function redactUserinfo(message: string): string {
  return message.replace(/\/\/[^/\s]*@/g, '//');
}

/** A module source that could not be reached; git's text is kept as redacted detail. */
export function unreachable(
  name: string,
  cause?: unknown,
  action = 'check for updates',
): ModuleRequestError {
  return new ModuleRequestError(
    `Couldn't ${action}: '${name}' is unreachable`,
    cause instanceof Error ? redactUserinfo(cause.message) : undefined,
  );
}

/**
 * Thrown when a card is not in the project, or not in the named container.
 * @param container 'project' or a template's name; the project when omitted.
 */
export class CardNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(cardKey: string, container?: string) {
    super(
      !container || container === 'project'
        ? `Card '${cardKey}' does not exist in the project`
        : `Card '${cardKey}' is not part of template '${container}'`,
    );
    this.name = 'CardNotFoundError';
    this.details = { cardKey, ...(container && { container }) };
  }
}

/**
 * Thrown while loading cards when a card key is not unique across the project
 * and all of its templates.
 */
export class DuplicateCardKeyError extends DomainError {
  readonly code = 'conflict';
  constructor(public readonly cardKeys: string[]) {
    super(`Duplicate card keys found: ${cardKeys.join(', ')}`);
    this.name = 'DuplicateCardKeyError';
  }
}
/**
 * Stores the context of a macro error that originated from another macro
 */
export interface MacroDependency {
  macroName: string;
  parameters: string;
  output?: string;
}
/**
 * Thrown when a macro fails to execute.
 */
export class MacroError extends DomainError {
  readonly code = 'macro';
  public context: {
    cardKey: string;
    macroName: string;
    parameters: string;
    dependency?: MacroDependency;
  };

  constructor(
    message: string,
    cardKey: string,
    macroName: string,
    parameters: string,
    dependency?: MacroDependency,
  ) {
    super(message);
    this.name = 'MacroError';
    this.context = {
      cardKey,
      macroName,
      parameters,
      dependency,
    };
  }
}

/**
 * Thrown on a write to a container that belongs to an imported module.
 */
export class ReadOnlyContainerError extends DomainError {
  readonly code = 'read-only';
  constructor(public readonly container: string) {
    super(`Cannot modify imported module templates`);
    this.name = 'ReadOnlyContainerError';
    this.details = { container };
  }
}

/**
 * Thrown when a card would be placed under itself or one of its descendants.
 */
export class CycleError extends DomainError {
  readonly code = 'cycle';
  constructor(public readonly cardKey: string) {
    super(
      `Card '${cardKey}' cannot be placed under itself or one of its descendants`,
    );
    this.name = 'CycleError';
    this.details = { cardKey };
  }
}

/**
 * Thrown when a card would move between the project and a template.
 */
export class ContainerMismatchError extends DomainError {
  readonly code = 'container-mismatch';
  constructor(message: string) {
    super(message);
    this.name = 'ContainerMismatchError';
  }
}

/**
 * Thrown when the project's logic denies an operation on a card.
 */
export class PermissionDeniedError extends DomainError {
  readonly code = 'permission-denied';
  constructor(public readonly reasons: string[]) {
    super(reasons.join('; '));
    this.name = 'PermissionDeniedError';
    this.details = { reasons };
  }
}

/**
 * Thrown when an action fails after it may have written, or in a program
 * after the first. Takes the code of a DomainError cause; 'validation'
 * otherwise. The cause's details, if any, are in details.cause.
 */
export class ActionFailedError extends DomainError {
  readonly code: ErrorCode;
  /**
   * @param message What failed, for the user.
   * @param program The failing program, from 1.
   * @param effect The failing effect's atom, if an effect failed.
   * @param cause What failed.
   */
  constructor(
    message: string,
    program: number,
    effect: string | undefined,
    cause: unknown,
  ) {
    super(message, { cause });
    this.name = 'ActionFailedError';
    this.code = cause instanceof DomainError ? cause.code : 'validation';
    this.details = {
      program,
      ...(effect && { effect }),
      ...(cause instanceof DomainError &&
        cause.details && { cause: cause.details }),
    };
  }
}

/**
 * Thrown when a named resource is not in the project.
 */
export class ResourceNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(
    public readonly resourceName: string,
    message = `Resource '${resourceName}' does not exist in the project`,
  ) {
    super(message);
    this.name = 'ResourceNotFoundError';
    this.details = { resourceName };
  }
}

/**
 * Thrown when a card has no attachment of the given file name.
 */
export class AttachmentNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(
    public readonly cardKey: string,
    public readonly fileName: string,
    options?: ErrorOptions,
  ) {
    super(`Attachment '${fileName}' not found for card ${cardKey}`, options);
    this.name = 'AttachmentNotFoundError';
    this.details = { cardKey, fileName };
  }

  /**
   * For an attachment asked for by its git object id: the card has no
   * attachment with that object id in a changeset's changes.
   */
  static byObjectId(cardKey: string, oid: string): AttachmentNotFoundError {
    const error = new AttachmentNotFoundError(cardKey, '');
    error.message = `No attachment with object id ${oid} in the changes of card ${cardKey}`;
    error.details = { cardKey, oid };
    return error;
  }
}

/**
 * Thrown when a project is not in the directory.
 */
export class ProjectNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(public readonly prefix: string) {
    super(`Project '${prefix}' not found`);
    this.name = 'ProjectNotFoundError';
    this.details = { prefix };
  }
}

/**
 * Thrown when a project's prefix is already taken in the directory.
 */
export class ProjectExistsError extends DomainError {
  readonly code = 'conflict';
  constructor(public readonly prefix: string) {
    super(`Project with prefix '${prefix}' already exists`);
    this.name = 'ProjectExistsError';
    this.details = { prefix };
  }
}

/**
 * Thrown when a disposed workspace is used.
 */
export class WorkspaceDisposedError extends DomainError {
  readonly code = 'workspace-disposed';
  constructor(message: string = 'Workspace has been disposed') {
    super(message);
    this.name = 'WorkspaceDisposedError';
  }
}

/**
 * Thrown when a write starts with no actor: every outermost write is opened
 * by a workspace handle, or by internal code as the system.
 */
export class MissingActorError extends DomainError {
  readonly code = 'internal';
  constructor() {
    super('A write must be opened with an actor');
    this.name = 'MissingActorError';
  }
}

/**
 * Thrown when a changeset cannot be merged because the project moved on
 * since its base.
 */
export class ChangeSetBehindError extends DomainError {
  readonly code = 'changeset-behind';
  constructor(id: string, base: string, projectHead: string) {
    super(`Changeset '${id}' is behind the project; update it before merging`);
    this.name = 'ChangeSetBehindError';
    this.details = { id, base, projectHead };
  }
}

const BUSY_TEXT: Record<ChangeSetActivity, string> = {
  update: 'updated',
  revert: 'reverted',
  merge: 'merged',
  discard: 'discarded',
};

/**
 * Thrown when a write reaches a changeset that is being updated, reverted,
 * merged or discarded.
 */
export class ChangeSetBusyError extends DomainError {
  readonly code = 'changeset-busy';
  constructor(id: string, doing: ChangeSetActivity) {
    super(`Changeset '${id}' is being ${BUSY_TEXT[doing]}; try again shortly`);
    this.name = 'ChangeSetBusyError';
    this.details = { id, doing };
  }
}

/**
 * Thrown when a changeset has edits or commits that no step records.
 * @param id The changeset.
 * @param unrecorded Whether the worktree has edits, the files they are in
 *        (relative to the project) and the commits made with plain git.
 */
export class ChangeSetUnrecordedError extends DomainError {
  readonly code = 'changeset-unrecorded';
  constructor(id: string, unrecorded: UnrecordedEdits) {
    super(
      `Changeset '${id}' has changes not made through Cyberismo; drop them first`,
    );
    this.name = 'ChangeSetUnrecordedError';
    this.details = {
      id,
      dirty: unrecorded.dirty,
      files: unrecorded.files,
      commits: unrecorded.commits,
    };
  }
}

/**
 * Thrown when an operation that cannot run inside a changeset is called on
 * one.
 */
export class ChangeSetBlockedError extends DomainError {
  readonly code = 'changeset-blocked';
  constructor(operation: string) {
    super(`'${operation}' cannot be done in a changeset; do it in the project`);
    this.name = 'ChangeSetBlockedError';
    this.details = { operation };
  }
}

/**
 * Thrown when a changeset that was merged or discarded is opened or used.
 */
export class ChangeSetClosedError extends DomainError {
  readonly code = 'changeset-closed';
  constructor(id: string, status: Exclude<ChangeSetStatus, 'active'>) {
    super(`Changeset '${id}' was ${status}`);
    this.name = 'ChangeSetClosedError';
    this.details = { id, status };
  }
}

/**
 * Thrown when a project has no changeset of the given id.
 */
export class ChangeSetNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(id: string) {
    super(`Changeset '${id}' not found`);
    this.name = 'ChangeSetNotFoundError';
    this.details = { id };
  }
}

/**
 * Thrown when an operation needs a project without open changesets.
 */
export class ChangeSetsOpenError extends DomainError {
  readonly code = 'conflict';
  constructor(ids: string[]) {
    super(
      `The project has open changesets (${ids.join(', ')}); merge or discard them first`,
    );
    this.name = 'ChangeSetsOpenError';
    this.details = { ids };
  }
}

/**
 * Thrown when a changeset management call reaches a project that cannot
 * have changesets.
 */
export class ChangeSetsUnavailableError extends DomainError {
  readonly code = 'conflict';
  /**
   * @param prefix The project.
   * @param reason Why it cannot, in words that hold no paths.
   */
  constructor(prefix: string, reason?: string) {
    super(
      `Project '${prefix}' cannot have changesets${reason ? `: ${reason}` : ''}`,
    );
    this.name = 'ChangeSetsUnavailableError';
    this.details = { prefix, ...(reason && { reason }) };
  }
}

/**
 * Thrown when a local folder opens with a changeset folder set that cannot
 * be used. Unlike the built-in default, which only turns changesets off, a
 * folder that was set stops the open.
 */
export class ChangeSetsDirError extends Error {
  /**
   * @param dir The folder, as it was set.
   * @param reason Why it cannot be used.
   */
  constructor(
    readonly dir: string,
    readonly reason: string,
  ) {
    super(`${reason}: '${dir}'`);
    this.name = 'ChangeSetsDirError';
  }
}

/**
 * Thrown when a merge would add validation errors to the project.
 * @param id The changeset.
 * @param errors The validation errors that the project does not have, one
 *        per line, without paths.
 */
export class ChangeSetInvalidError extends DomainError {
  readonly code = 'changeset-invalid';
  constructor(id: string, errors: string[]) {
    super(
      `Changeset '${id}' cannot be merged: it adds validation errors to the project`,
    );
    this.name = 'ChangeSetInvalidError';
    this.details = { id, errors };
  }
}

/**
 * Thrown when a merge would leave the project with logic programs that
 * cannot be solved together.
 * @param id The changeset.
 * @param errors The logic failures that the project does not have, without
 *        paths.
 */
export class ChangeSetLogicError extends DomainError {
  readonly code = 'changeset-logic-failed';
  constructor(id: string, errors: string[]) {
    super(
      `Changeset '${id}' cannot be merged: the logic programs fail with its changes`,
    );
    this.name = 'ChangeSetLogicError';
    this.details = { id, errors };
  }
}

/**
 * Thrown when a merge failed after it moved the project, and the project
 * could not be moved back: it is left at the changeset's head.
 * @param id The changeset.
 * @param old Commit the project was at before the merge.
 * @param head Commit the merge moved the project to.
 */
export class ChangeSetMergeUndoError extends DomainError {
  readonly code = 'merge-undo-failed';
  constructor(id: string, old: string, head: string, options?: ErrorOptions) {
    super(
      `Merging changeset '${id}' failed, and the project could not be moved back from '${head}' to '${old}'`,
      options,
    );
    this.name = 'ChangeSetMergeUndoError';
    this.details = { id, old, head };
  }
}

/**
 * Thrown when a changeset cannot be merged because the project, which
 * commits its writes, has changes that are not committed: edits made by
 * hand. The merge's write would commit them in its name.
 * @param id The changeset.
 * @param files The files with the changes, relative to the project.
 */
export class ChangeSetProjectEditedError extends DomainError {
  readonly code = 'project-uncommitted';
  constructor(id: string, files: string[]) {
    super(
      `Changeset '${id}' cannot be merged: the project has changes not made through Cyberismo; commit or undo them first`,
    );
    this.name = 'ChangeSetProjectEditedError';
    this.details = { id, files };
  }
}

/**
 * Thrown when a card cannot be reverted on its own: another card's op
 * changed it.
 * @param cardKey The card to revert.
 * @param via The op that changed it, and the card that op was on.
 */
export class CardRevertError extends DomainError {
  readonly code = 'conflict';
  constructor(cardKey: string, via: { op: string; card: string }) {
    super(
      `Card '${cardKey}' was changed by ${via.op} on '${via.card}'; revert that card`,
    );
    this.name = 'CardRevertError';
    this.details = { cardKey, via };
  }
}

/**
 * Thrown when a revert is given a plan made before the changeset changed.
 */
export class RevertPlanStaleError extends DomainError {
  readonly code = 'conflict';
  constructor(id: string, cardKey: string) {
    super(
      `The changeset changed since the revert of '${cardKey}' was planned; plan it again`,
    );
    this.name = 'RevertPlanStaleError';
    this.details = { id, cardKey };
  }
}

/**
 * Thrown when a card is marked reviewed as the reviewer saw it, but it
 * changed since.
 */
export class ReviewStaleError extends DomainError {
  readonly code = 'conflict';
  constructor(id: string, cardKey: string) {
    super(
      `Card '${cardKey}' of changeset '${id}' changed after it was shown; review it again`,
    );
    this.name = 'ReviewStaleError';
    this.details = { id, cardKey };
  }
}

/**
 * Thrown when a card a changeset does not change is marked as reviewed.
 */
export class CardUnchangedError extends DomainError {
  readonly code = 'not-found';
  constructor(id: string, cardKey: string) {
    super(`Changeset '${id}' does not change card '${cardKey}'`);
    this.name = 'CardUnchangedError';
    this.details = { id, cardKey };
  }
}
