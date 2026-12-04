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
import {
  openChangeSets,
  openWorkspace,
  type OpenedChangeSets,
} from './open.js';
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

// The lists in a changeset refusal's details that say what to fix, with
// the label of their items as 'changeset diff' shows them: files with
// changes, commits and errors.
const LISTED: Partial<Record<ErrorCode, Record<string, string>>> = {
  'changeset-unrecorded': { files: '', commits: 'commit ' },
  'changeset-invalid': { errors: '' },
  'changeset-logic-failed': { errors: '' },
  'project-uncommitted': { files: '' },
};

// The lines that a refusal's details list, indented.
function listedLines(error: DomainError): string[] {
  return Object.entries(LISTED[error.code] ?? {}).flatMap(([key, label]) => {
    const list = error.details?.[key];
    return Array.isArray(list) ? list.map((item) => `  ${label}${item}`) : [];
  });
}

// A domain error's message; a module request adds git's text, and a
// changeset refusal what it lists, which only the CLI shows.
function domainMessage(error: DomainError): string {
  const message =
    error instanceof ModuleRequestError && error.detail
      ? `${error.message}\n${error.detail}`
      : error.message;
  return [message, ...listedLines(error)].join('\n');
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

// Runs an operation on the changesets of the command's project, and closes
// them after; a failure exits with its code.
export async function onChangeSets<T>(
  options: AllCommandOptions,
  operation: (opened: OpenedChangeSets) => Promise<T>,
): Promise<T> {
  let opened: OpenedChangeSets | undefined;
  let outcome: { value: T } | { error: unknown };
  try {
    opened = await openChangeSets(options);
    outcome = { value: await operation(opened) };
  } catch (error) {
    outcome = { error };
  }
  await opened?.dispose();
  return 'error' in outcome ? failWith(outcome.error) : outcome.value;
}
