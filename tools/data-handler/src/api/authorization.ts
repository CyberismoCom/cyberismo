// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Authorization. Who may take which action is the host's policy, handed to a
 * workspace as its `Permits` when it is opened.
 */

import { actionCovers, type ActionRequest } from '@cyberismo/model';
import { ActionDeniedError } from '../shared/exceptions/index.js';

/** The host's answer to whether a handle's actor may take an action. */
export type Permits = (request: ActionRequest) => boolean;

/** Every action is allowed: a local, single-user host such as the CLI. */
export const PERMIT_ALL: Permits = () => true;

/** Only reading the project, and the actions under it, is allowed. */
export const PERMIT_READ: Permits = (request) =>
  actionCovers('project.read', request.action);

/** Refuses with ActionDeniedError unless `permits` allow `request`. */
export function demand(permits: Permits, request: ActionRequest): void {
  if (!permits(request)) {
    throw new ActionDeniedError(request);
  }
}
