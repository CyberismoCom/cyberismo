// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ErrorObject } from 'ajv';
import type { ActionRequest, ErrorCode } from '@cyberismo/model';

/**
 * An error the edges (HTTP, CLI) map by its 'code'. 'details' is wire-safe
 * context for the response body.
 */
export abstract class DomainError extends Error {
  abstract readonly code: ErrorCode;
  public details?: Record<string, unknown>;
  /**
   * More text for CLI users, such as git's output. Only the CLI shows it;
   * the backend sends 'code', 'message' and 'details' alone.
   */
  public detail?: string;
}

/**
 * A failed write that says what it kept: the project may be partly updated,
 * until the write's rollback reports it restored the project's files.
 */
export abstract class WriteFailedError extends DomainError {
  private restored = false;

  constructor(
    /** What failed, as a sentence. */
    private readonly summary: string,
    options?: ErrorOptions,
  ) {
    super(`${summary} The project may be partly updated.`, options);
  }

  /** Whether the write's rollback restored the project's files. */
  get rolledBack(): boolean {
    return this.restored;
  }

  /** Called by the write's rollback once it restored the project's files. */
  markRolledBack(): void {
    const message = `${this.summary} No changes were kept.`;
    // A function, so that '$' in the message is not read as a pattern.
    this.stack = this.stack?.replace(this.message, () => message);
    this.message = message;
    this.restored = true;
  }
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

/**
 * Thrown when a macro needs a card, and the content is rendered without one,
 * as when a report runs without a card. It fails the render as a whole, and
 * does not become an error message in the content.
 */
export class MacroNeedsCardError extends DomainError {
  readonly code = 'validation';
  constructor(
    public readonly macroName: string,
    message = `The ${macroName} macro needs a card, but it runs without one. Give the card in the macro, or run the report for a card.`,
  ) {
    super(message);
    this.name = 'MacroNeedsCardError';
  }
}

/**
 * Thrown when a macro fails in a check report. A check report must not pass
 * with an error in its output, so the error fails the run as a whole, and
 * does not become an error message in the content.
 */
export class MacroFailsCheckError extends DomainError {
  readonly code = 'validation';
  constructor(message: string) {
    super(`A macro failed in the check report: ${message}`);
    this.name = 'MacroFailsCheckError';
  }
}

/**
 * A module request the project cannot carry out: the request is well formed,
 * but the module or the version asked for cannot be used.
 */
export class ModuleRequestError extends DomainError {
  readonly code = 'module-request';
  constructor(
    message: string,
    /** Redacted git text for CLI users; never for API responses. */
    detail?: string,
  ) {
    super(message);
    this.detail = detail;
    this.name = 'ModuleRequestError';
  }
}

/** A module source that did not answer; trying again later may work. */
export class ModuleUnreachableError extends DomainError {
  readonly code = 'module-unreachable';
  constructor(
    message: string,
    /** Redacted git text for CLI users; never for API responses. */
    detail?: string,
  ) {
    super(message);
    this.detail = detail;
    this.name = 'ModuleUnreachableError';
  }
}

/** A module named in a request is not declared in the project. */
export class ModuleNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(public readonly module: string) {
    super(`Module '${module}' is not part of the project`);
    this.name = 'ModuleNotFoundError';
    this.details = { module };
  }
}

/**
 * A module request conflicts with the project's modules: their declared
 * ranges or sources, or a change made while the operation was fetching.
 */
export class ModuleConflictError extends DomainError {
  readonly code = 'conflict';
  constructor(
    message = "The project's modules changed while this operation was fetching; run it again",
  ) {
    super(message);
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
): ModuleUnreachableError {
  return new ModuleUnreachableError(
    `Couldn't ${action}: '${name}' is unreachable`,
    cause instanceof Error ? redactUserinfo(cause.message) : undefined,
  );
}

/**
 * Thrown when a card is not in the project, or not in the named container.
 * @param container 'project', 'templates' (any template) or a template's
 *   name; the project when omitted.
 */
export class CardNotFoundError extends DomainError {
  readonly code = 'not-found';
  constructor(cardKey: string, container?: string) {
    super(
      !container || container === 'project'
        ? `Card '${cardKey}' does not exist in the project`
        : container === 'templates'
          ? `Card '${cardKey}' is not a template card`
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
 * Thrown when a card would move between the project and a template, or be
 * linked to a card on the other side.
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
 * Thrown when the host's policy does not let a handle's actor take the action
 * an operation needs.
 */
export class ActionDeniedError extends DomainError {
  readonly code = 'permission-denied';
  constructor(public readonly request: ActionRequest) {
    super(`Not permitted: ${request.action}`);
    this.name = 'ActionDeniedError';
    this.details = { ...request };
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
