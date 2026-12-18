// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import type { ProjectDirectory } from '@cyberismo/data-handler';
import type { AccessPolicy } from '../../auth/policy.js';
import {
  searchFiltersSchema,
  searchRequestSchema,
} from '@cyberismo/model/search/request';
import { zValidator } from '../../middleware/zvalidator.js';

/** Card search across the projects the user may read. */
export function createSearchRouter(
  directory: ProjectDirectory,
  policy: AccessPolicy,
) {
  const router = new Hono();

  /**
   * @swagger
   * /api/search:
   *   post:
   *     summary: Search cards
   *     description: A page of the cards that match the words and filters, in the projects the user may read
   *     responses:
   *       200:
   *         description: hits, total and stale
   *       400:
   *         description: Malformed query
   *       503:
   *         description: Search is not available
   */
  router.post('/', zValidator('json', searchRequestSchema), async (c) => {
    const user = c.get('user');
    return c.json(
      await directory.search.query(c.req.valid('json'), (prefix) =>
        policy.project(user, prefix),
      ),
    );
  });

  /**
   * @swagger
   * /api/search/filters:
   *   post:
   *     summary: Search filter options
   *     description: What the search filter menus offer for the projects the user may read
   *     responses:
   *       200:
   *         description: Card types, states, labels and, for one card type, fields
   */
  router.post(
    '/filters',
    zValidator('json', searchFiltersSchema),
    async (c) => {
      const user = c.get('user');
      return c.json(
        await directory.search.filters(c.req.valid('json'), (prefix) =>
          policy.project(user, prefix),
        ),
      );
    },
  );

  return router;
}
