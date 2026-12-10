// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ProjectDirectory } from '@cyberismo/data-handler';
import { createApp } from '../../src/app.js';
import { MockRole, mockRoleOf, mockRolePolicy } from '../../src/auth/mock.js';
import type { AccessPolicy } from '../../src/auth/policy.js';
import type { AuthProvider } from '../../src/auth/types.js';
import type { TreeOptions } from '../../src/types.js';
import type { UserInfo } from '../../src/types.js';

/** What a test has made read-only: the instance, or some projects. */
export interface TestFreeze {
  readOnly: boolean;
  projects: Record<string, { readOnly: boolean }>;
}

let frozen: TestFreeze = { readOnly: false, projects: {} };

/**
 * Makes the instance, or projects, read-only under `testPolicy`, as a host
 * whose answer changes would; lifted by setting nothing read-only.
 */
export function setPolicy(freeze: TestFreeze): void {
  frozen = freeze;
}

const isFrozen = (prefix?: string) =>
  frozen.readOnly ||
  (prefix !== undefined && frozen.projects[prefix]?.readOnly === true);

// Reading is all that a freeze leaves, to everyone but admins.
const unlessFrozen =
  (user: UserInfo, prefix?: string) => (request: { action: string }) =>
    mockRoleOf(user) === MockRole.Admin ||
    !isFrozen(prefix) ||
    request.action === 'project.read';

/**
 * The policy of the tests: the mock roles' grants, with what `setPolicy`
 * freezes read at each check.
 */
export const testPolicy: AccessPolicy = {
  project: (user, prefix) => {
    const role = mockRolePolicy.project(user, prefix);
    const open = unlessFrozen(user, prefix);
    return (request) => role(request) && open(request);
  },
  directory: (user) => {
    const role = mockRolePolicy.directory(user);
    const open = unlessFrozen(user);
    return (request) => role(request) && open(request);
  },
  connectorRoutes: (user, prefix) => {
    const role = mockRolePolicy.connectorRoutes!(user, prefix);
    // A freeze takes a connector's changes away; anyone else keeps what
    // they have elsewhere in the project.
    const open =
      mockRoleOf(user) === MockRole.Connector
        ? () => !isFrozen(prefix)
        : unlessFrozen(user, prefix);
    return (request) => role(request) && open(request);
  },
};

/** The app as the tests use it: with `testPolicy` unless given another. */
export function roleApp(
  auth: AuthProvider,
  directory: ProjectDirectory,
  opts?: TreeOptions,
  exportPrefixes?: string[],
  multiProjectRoot?: string,
  policy: AccessPolicy = testPolicy,
) {
  return createApp(
    auth,
    directory,
    policy,
    opts,
    exportPrefixes,
    multiProjectRoot,
  );
}
