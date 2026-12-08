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
  // Service accounts that keep calculations up to date. They take it only
  // on the two routes of auth/connector.ts, and have nothing elsewhere.
  [UserRole.Connector]: ['configuration.write'],
};

/**
 * Which projects, or the whole instance, are read-only now. It is asked at
 * each check, so a freeze applies to handles and streams already open.
 */
export interface Freeze {
  /** Whether the whole instance is read-only. */
  instance(): boolean;
  /** Whether the project is read-only, by itself or with the instance. */
  project(prefix: string): boolean;
}

// What a frozen project still lets anyone but those who lift freezes do.
const FROZEN: readonly Grant[] = ['project.read'];

function granted(grants: readonly Grant[], request: ActionRequest): boolean {
  return grants.some((action) => actionCovers(action, request.action));
}

// `permits` while `frozen` says no; only FROZEN while it says yes, unless
// `exempt`.
function frozenPermits(
  permits: Permits,
  frozen: () => boolean,
  exempt: () => boolean,
): Permits {
  return (request) =>
    permits(request) === true &&
    (!frozen() || granted(FROZEN, request) || exempt());
}

/**
 * `policy`, under which a project `freeze` makes read-only, or every
 * project while the instance is, lets anyone only read it. Those whom
 * `policy` lets take 'settings.write' outside any one project are left
 * as they are: they are how a freeze gets lifted. A host adds a freeze of
 * its own by wrapping its policy, or `defaultPolicy`, with this.
 */
export function withFreeze(policy: AccessPolicy, freeze: Freeze): AccessPolicy {
  const exempt = (user: UserInfo) => () =>
    policy.directory(user)({ action: 'settings.write' }) === true;
  return {
    project: (user, prefix) =>
      frozenPermits(
        policy.project(user, prefix),
        () => freeze.project(prefix),
        exempt(user),
      ),
    directory: (user) =>
      frozenPermits(
        policy.directory(user),
        () => freeze.instance(),
        exempt(user),
      ),
  };
}

/** What a user may do by their role alone (`ROLE_GRANTS`). */
export const rolePolicy: AccessPolicy = {
  project: (user) => permitsOf(user.role),
  directory: (user) => permitsOf(user.role),
};

function permitsOf(role: UserRole): Permits {
  const grants: readonly Grant[] = Object.hasOwn(ROLE_GRANTS, role)
    ? ROLE_GRANTS[role]
    : [];
  return (request) => granted(grants, request);
}

/**
 * The open-source host's policy: what a user may do follows their role,
 * and a project, or the whole instance, that the overlay has frozen lets
 * only administrators change it. The freeze is read at each check, so it
 * applies as soon as the overlay reports it.
 */
export const defaultPolicy: AccessPolicy = withFreeze(rolePolicy, {
  instance: isInstanceReadOnly,
  project: isProjectReadOnly,
});
