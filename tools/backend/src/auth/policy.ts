// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Who may take which action. data-handler declares and checks what every
 * operation needs; the host only says what an authenticated user may do,
 * as the Permits it opens the user's workspace with.
 */

import { actionCovers, type ActionRequest } from '@cyberismo/model';
import type { Permits } from '@cyberismo/data-handler';
import { isInstanceReadOnly, isProjectReadOnly } from '../overlay.js';
import { UserRole, type UserInfo } from '../types.js';

/** An action a role may take, or a group of them ('*' is every action). */
export type Grant = string;

/**
 * The host's policy: the permits of a user. Permits are asked at each
 * check, and an open event stream keeps the ones it opened with, so a
 * policy whose answer can change answers from inside the permits.
 */
export interface AccessPolicy {
  /** What `user` may do in the project `prefix`. */
  project(user: UserInfo, prefix: string): Permits;
  /**
   * What `user` may do outside any one project: create and clone projects,
   * and connect to MCP, which needs 'cards.write'.
   */
  directory(user: UserInfo): Permits;
}

/** What each role may do. */
export const ROLE_GRANTS: Record<UserRole, readonly Grant[]> = {
  [UserRole.Reader]: ['project.read'],
  [UserRole.Editor]: ['project.read', 'cards.write', 'projects.create'],
  [UserRole.Admin]: ['*'],
  // Service accounts that keep calculations up to date: nothing here, only
  // the two routes of auth/connector.ts.
  [UserRole.Connector]: [],
};

// What a frozen project still lets anyone but an administrator do.
const FROZEN: readonly Grant[] = ['project.read'];

function granted(grants: readonly Grant[], request: ActionRequest): boolean {
  return grants.some((action) => actionCovers(action, request.action));
}

// The grants of `role`, with those of FROZEN only while `frozen` says so.
// Administrators keep theirs: they are how a freeze gets lifted.
function permitsOf(role: UserRole, frozen: () => boolean): Permits {
  const grants: readonly Grant[] = Object.hasOwn(ROLE_GRANTS, role)
    ? ROLE_GRANTS[role]
    : [];
  return (request) =>
    granted(grants, request) &&
    (role === UserRole.Admin || !frozen() || granted(FROZEN, request));
}

/**
 * The open-source host's policy: what a user may do follows their role,
 * and a project, or the whole instance, that the overlay has frozen lets
 * only administrators change it. The freeze is read at each check, so it
 * applies as soon as the overlay reports it.
 */
export const defaultPolicy: AccessPolicy = {
  project: (user, prefix) =>
    permitsOf(user.role, () => isProjectReadOnly(prefix)),
  directory: (user) => permitsOf(user.role, isInstanceReadOnly),
};
