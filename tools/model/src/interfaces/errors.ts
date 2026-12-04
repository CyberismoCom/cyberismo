// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** What went wrong, as the app, CLI and MCP see it across the wire. */
export const ERROR_CODES = [
  'not-found',
  'read-only',
  'permission-denied',
  'cycle',
  'conflict',
  'validation',
  'container-mismatch',
  'schema-not-found',
  'module-request',
  'macro',
  'replay-failed',
  'workspace-disposed',
  'logic-invalid',
  'logic-non-total',
  'logic-unavailable',
  'logic-internal',
  'changeset-behind',
  'changeset-busy',
  'changeset-unrecorded',
  'changeset-blocked',
  'changeset-closed',
  'changeset-invalid',
  'changeset-logic-failed',
  'merge-undo-failed',
  'project-uncommitted',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * An error response body. 'error' repeats 'message': the app reads 'error'.
 */
export interface ErrorBody {
  error: string;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

/** The HTTP status each error code is served with. */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  'not-found': 404,
  'read-only': 403,
  'permission-denied': 403,
  cycle: 409,
  conflict: 409,
  validation: 400,
  'container-mismatch': 400,
  'schema-not-found': 500,
  'module-request': 500,
  macro: 500,
  'replay-failed': 500,
  // The project was reopened; a new handle over it answers.
  'workspace-disposed': 503,
  // A logic program or query is wrong.
  'logic-invalid': 400,
  // The logic programs have no single total answer.
  'logic-non-total': 422,
  // The logic backend cannot answer now; see ERROR_HTTP_HEADERS.
  'logic-unavailable': 503,
  'logic-internal': 500,
  // The project moved on since the changeset's base; update it first.
  'changeset-behind': 409,
  // Another operation holds the changeset; see ERROR_HTTP_HEADERS.
  'changeset-busy': 409,
  // The changeset has edits or commits that no step records.
  'changeset-unrecorded': 409,
  // The operation cannot run inside a changeset.
  'changeset-blocked': 409,
  // The changeset was merged or discarded.
  'changeset-closed': 410,
  // A merge would add validation errors to the project.
  'changeset-invalid': 409,
  // A merge would leave logic programs that cannot be solved.
  'changeset-logic-failed': 409,
  // A merge failed, and the project could not be moved back from it.
  'merge-undo-failed': 500,
  // The project has changes made by hand that are not committed, which a
  // merge would commit; commit or undo them first.
  'project-uncommitted': 409,
  internal: 500,
};

/** The HTTP headers an error code is served with, besides the usual ones. */
export const ERROR_HTTP_HEADERS: Partial<
  Record<ErrorCode, Record<string, string>>
> = {
  // Retry once the logic backend has rebuilt its programs.
  'logic-unavailable': { 'Retry-After': '5' },
  // Retry once that operation has ended.
  'changeset-busy': { 'Retry-After': '2' },
};
