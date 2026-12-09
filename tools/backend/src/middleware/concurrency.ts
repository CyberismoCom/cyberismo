// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MiddlewareHandler } from 'hono';

/**
 * Lets at most `limit` requests run at once. The other requests wait in a
 * queue and run in the order they came.
 *
 * The static site export uses it in place of the pool of `toSSG`. That pool
 * polls with a timer, and each poll adds a promise to the request that
 * waits. When requests are slow, such as when a logic program takes minutes
 * to ground, a few thousand waiting requests fill the heap with these
 * promises.
 * @param limit - The number of requests that may run at once.
 */
export function concurrencyLimit(limit: number): MiddlewareHandler {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (_c, next) => {
    if (running < limit) {
      running++;
    } else {
      // The request that ends hands its place to this one.
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      await next();
    } finally {
      const nextRequest = waiting.shift();
      if (nextRequest) {
        nextRequest();
      } else {
        running--;
      }
    }
  };
}
