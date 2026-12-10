// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { noticesFor, type NoticeSources } from '@cyberismo/data-handler';
import { zValidator } from '../../middleware/zvalidator.js';
import type { AccessPolicy } from '../../auth/policy.js';
import type { AppVars } from '../../types.js';
import { noticesQuerySchema } from './schema.js';

/** The notices of the host and of the instance's administrators. */
export function createNoticesRouter(
  sources: NoticeSources,
  policy: AccessPolicy,
) {
  const router = new Hono<{ Variables: AppVars }>();

  /**
   * @swagger
   * /api/notices:
   *   get:
   *     summary: Notices for the user
   *     description: The host's notices and the instance's announcements, for the whole instance and for the projects the user may read; with `project`, only that project's besides the instance's.
   *     parameters:
   *       - name: project
   *         in: query
   *         required: false
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The notices, each with its source (host or admin)
   */
  router.get('/', zValidator('query', noticesQuerySchema), async (c) => {
    const user = c.get('user')!;
    const { project } = c.req.valid('query');
    return c.json(
      await noticesFor(
        sources,
        (prefix) => policy.project(user, prefix),
        project,
      ),
    );
  });

  return router;
}
