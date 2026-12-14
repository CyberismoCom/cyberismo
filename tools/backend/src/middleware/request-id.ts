// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomBytes } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { requestIdOf } from '@cyberismo/model';
import { withLogContext } from '@cyberismo/node-common/log';

// The header the request's ID is answered with.
const REQUEST_ID_HEADER = 'X-Request-Id';

// Enough for any ingress's ID. The client chooses the header, and it goes
// on every record of the request: more is not kept, so that it cannot
// swell the logs.
const INGRESS_ID_MAX_LENGTH = 200;

/**
 * Gives the request a new ID (`XXXX-XXXX`, see `requestIdOf`), puts it in
 * the `X-Request-Id` header of the response, and runs the rest of the
 * request in `withLogContext({ requestId })`. An `X-Request-Id` the request
 * came with, from an ingress, is not trusted to be unique: it is logged as
 * `ingressId` instead.
 */
export function requestId(): MiddlewareHandler {
  return async (c, next) => {
    const id = requestIdOf(randomBytes(8));
    const ingressId = c.req
      .header(REQUEST_ID_HEADER)
      ?.slice(0, INGRESS_ID_MAX_LENGTH);
    await withLogContext(
      { requestId: id, ...(ingressId && { ingressId }) },
      next,
    );
    // After the route: on a Response the route made itself, such as the
    // MCP transport's, only a header set now is kept.
    c.header(REQUEST_ID_HEADER, id);
  };
}
