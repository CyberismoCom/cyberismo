// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Who may take which action. data-handler declares and checks what every
 * operation needs; the host says what an authenticated user may do, as the
 * Permits it opens the user's workspace with. The open-source server has no
 * rules of its own: unless a host gives a policy, everyone may do anything.
 */

import { PERMIT_ALL, type Permits } from '@cyberismo/data-handler';
import type { UserInfo } from '../types.js';

/**
 * The host's policy: the permits of a user. Permits are asked at each
 * check, and an open event stream or MCP session keeps the ones it opened
 * with, so a policy whose answer can change answers from inside the
 * permits.
 */
export interface AccessPolicy {
  /** What `user` may do in the project `prefix`. */
  project(user: UserInfo, prefix: string): Permits;
  /**
   * What `user` may do outside any one project: create and clone projects,
   * change the instance settings, and connect to MCP, which needs
   * 'cards.write'.
   */
  directory(user: UserInfo): Permits;
  /**
   * What a connector (`kind: 'connector'`) may do in the project `prefix`
   * on the two routes that service accounts keep calculations up to date
   * through (auth/connector.ts), in place of `project`. Asked only for
   * connectors: anyone else has `project` there too. Unset, those routes
   * are like any other. Connectors are to get rules of their own.
   */
  connectorRoutes?(user: UserInfo, prefix: string): Permits;
}

/** The policy when a host gives none: everyone may do anything. */
export const allowAll: AccessPolicy = {
  project: () => PERMIT_ALL,
  directory: () => PERMIT_ALL,
};
