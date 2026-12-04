// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  DomainError,
  ModuleRequestError,
  type Workspace,
  errorFunction,
} from '@cyberismo/data-handler';
import type { ErrorCode } from '@cyberismo/model';

import { program } from './program.js';
import { openWorkspace } from './open.js';
import type { AllCommandOptions } from '../options.js';

// Shown when a failure carries no message of its own.
export const GENERIC_FAILURE_MESSAGE = 'Command failed';

// The process exit code for each error code. Every failure exits 1 today.
const EXIT_CODES: Record<ErrorCode, number> = {
  'not-found': 1,
  'read-only': 1,
  'permission-denied': 1,
  cycle: 1,
  conflict: 1,
  validation: 1,
  'container-mismatch': 1,
  'schema-not-found': 1,
  'module-request': 1,
  macro: 1,
  'replay-failed': 1,
  'workspace-disposed': 1,
  'logic-invalid': 1,
  'logic-non-total': 1,
  'logic-unavailable': 1,
  'logic-internal': 1,
  'changeset-behind': 1,
  'changeset-busy': 1,
  'changeset-unrecorded': 1,
  'changeset-blocked': 1,
  'changeset-closed': 1,
  'changeset-invalid': 1,
  'changeset-logic-failed': 1,
  'merge-undo-failed': 1,
  'project-uncommitted': 1,
  internal: 1,
};

export function exitCodeFor(code: ErrorCode): number {
  return EXIT_CODES[code];
}

// Prints the message, or a generic one when it is empty, and exits.
export function fail(message: string | undefined, exitCode = 1): never {
  return program.error(message || GENERIC_FAILURE_MESSAGE, { exitCode });
}

// A domain error's message; a module request adds git's text, which only
// the CLI shows.
function domainMessage(error: DomainError): string {
  return error instanceof ModuleRequestError && error.detail
    ? `${error.message}\n${error.detail}`
    : error.message;
}

// The message a failure prints.
export function errorMessage(error: unknown): string {
  return error instanceof DomainError
    ? domainMessage(error)
    : errorFunction(error);
}

// Fails with the exit code of the error's domain code.
export function failWith(error: unknown): never {
  if (error instanceof DomainError) {
    return fail(domainMessage(error), exitCodeFor(error.code));
  }
  return fail(error instanceof Error ? error.message : String(error));
}

// Runs an operation on the command's project; a failure exits with its code.
export async function onProject<T>(
  options: AllCommandOptions,
  operation: (ws: Workspace) => Promise<T>,
): Promise<T> {
  try {
    return await operation(await openWorkspace(options));
  } catch (error) {
    return failWith(error);
  }
}
