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
  'module-request',
  'module-unreachable',
  'macro',
  'replay-failed',
  'workspace-disposed',
  'logic-invalid',
  'logic-non-total',
  'logic-unavailable',
  'logic-internal',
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
  // The module or version asked for cannot be used in this project.
  'module-request': 422,
  // A module source did not answer; trying again later may work.
  'module-unreachable': 502,
  // A macro in the content cannot be run with its parameters.
  macro: 422,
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
  internal: 500,
};

/** The HTTP headers an error code is served with, besides the usual ones. */
export const ERROR_HTTP_HEADERS: Partial<
  Record<ErrorCode, Record<string, string>>
> = {
  // Retry once the logic backend has rebuilt its programs.
  'logic-unavailable': { 'Retry-After': '5' },
};
