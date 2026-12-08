// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Connectors keep a project's calculations up to date, through two routes
 * only, until they get an endpoint of their own: creating a calculation,
 * and changing one with an operation. On those two routes, and nowhere
 * else, they have what the policy gives them in the project (by
 * ROLE_GRANTS, 'configuration.write', and nothing while the project is
 * frozen); elsewhere they have nothing.
 */

import type { Context } from 'hono';

// The routes, under the path a project's routes are mounted at.
const CONNECTOR_ROUTES = [
  /^\/api\/projects\/[^/]+\/calculations$/,
  /^\/api\/projects\/[^/]+\/resources\/[^/]+\/calculations\/[^/]+\/operation$/,
];

/** Whether the request is to one of the routes a connector may use. */
export function isConnectorRoute(c: Context): boolean {
  return (
    c.req.method === 'POST' &&
    CONNECTOR_ROUTES.some((route) => route.test(c.req.path))
  );
}
