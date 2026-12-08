// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Connectors keep a project's calculations up to date, through two routes
 * only, until they get an endpoint of their own: creating a calculation,
 * and changing one with an operation. On those routes the host's policy
 * answers through `connectorRoutes` (auth/policy.ts).
 */

import type { Context } from 'hono';

// The routes, under either path that the routes of a workspace are mounted at.
const CONNECTOR_ROUTES = [
  /^\/api\/(?:workspaces|projects)\/[^/]+\/calculations$/,
  /^\/api\/(?:workspaces|projects)\/[^/]+\/resources\/[^/]+\/calculations\/[^/]+\/operation$/,
];

/** Whether the request is to one of the routes a connector may use. */
export function isConnectorRoute(c: Context): boolean {
  return (
    c.req.method === 'POST' &&
    CONNECTOR_ROUTES.some((route) => route.test(c.req.path))
  );
}
