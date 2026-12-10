// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MiddlewareHandler } from 'hono';

/**
 * Lets at most `limit` requests run at once. The other requests wait in a
 * queue and run in the order they came.
 *
 * A request gives up its place when its handler returns, not when the
 * response body has been read. A route whose body is a stream that does its
 * work lazily is therefore not limited. Keep such routes out of the export,
 * or hold the place until the stream ends.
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
  let waiting: (() => void)[] = [];
  // Index of the next request to run; the entries before it have run.
  let head = 0;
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
      if (head < waiting.length) {
        const nextRequest = waiting[head++];
        // Drop the entries that have run once they are half the array.
        if (head * 2 >= waiting.length) {
          waiting = waiting.slice(head);
          head = 0;
        }
        nextRequest();
      } else {
        running--;
      }
    }
  };
}
