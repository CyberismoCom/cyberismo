// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { noticesFor, type NoticeSources } from '@cyberismo/data-handler';
import type { AccessPolicy } from '../../auth/policy.js';
import type { AppVars } from '../../types.js';

/** The notices of the whole instance, for those who may read. */
export function createNoticesRouter(
  sources: NoticeSources,
  policy: AccessPolicy,
) {
  const router = new Hono<{ Variables: AppVars }>();

  /**
   * @swagger
   * /api/notices:
   *   get:
   *     summary: Notices of the instance
   *     description: The host's notices and the administrators' announcement for the whole instance. Needs project.read outside any one project.
   *     responses:
   *       200:
   *         description: The notices, each with its source (host or admin)
   *       403:
   *         description: The user may not read
   */
  router.get('/', async (c) =>
    c.json(await noticesFor(sources, policy.directory(c.get('user')!))),
  );

  return router;
}

/** The notices of a project, with the whole instance's, for its readers. */
export function createProjectNoticesRouter(sources: NoticeSources) {
  const router = new Hono<{ Variables: AppVars }>();

  /**
   * @swagger
   * /api/projects/{projectPrefix}/notices:
   *   get:
   *     summary: Notices of a project
   *     description: The host's notices and the administrators' announcements for the whole instance and for the project. Needs project.read.
   *     parameters:
   *       - name: projectPrefix
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The notices, each with its source (host or admin)
   *       403:
   *         description: The user may act in the project but not read it
   *       404:
   *         description: No such project, or one where the user may do nothing
   */
  router.get('/', async (c) =>
    c.json(
      await noticesFor(
        sources,
        c.get('permits'),
        c.req.param('projectPrefix')!,
      ),
    ),
  );

  return router;
}
