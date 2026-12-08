// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { zValidator } from '../../middleware/zvalidator.js';
import { PERMIT_ALL, type ProjectDirectory } from '@cyberismo/data-handler';
import { errorBody } from '../../common/errors.js';
import { requireRole } from '../../middleware/auth.js';
import { actorOf } from '../../middleware/commandManager.js';
import { isProjectReadOnly } from '../../overlay.js';
import { UserRole } from '../../types.js';
import { createProjectSchema, cloneProjectSchema } from './schema.js';

export function createProjectsRouter(
  directory: ProjectDirectory,
  multiProjectRoot?: string,
) {
  const router = new Hono();

  /**
   * @swagger
   * /api/projects:
   *   get:
   *     summary: List available projects
   *     description: Returns a list of all available projects
   *     responses:
   *       200:
   *         description: List of projects
   *       401:
   *         description: Unauthorized
   */
  router.get('/', requireRole(UserRole.Reader), async (c) => {
    return c.json({
      projects: (await directory.list(() => PERMIT_ALL)).map((project) => ({
        ...project,
        readOnly: isProjectReadOnly(project.prefix),
      })),
      canCreateProjects: !!multiProjectRoot,
    });
  });

  /**
   * @swagger
   * /api/projects:
   *   post:
   *     summary: Create a new project
   *     description: Creates a new project on disk, initializes git, adds default hub
   */
  router.post(
    '/',
    requireRole(UserRole.Editor),
    zValidator('json', createProjectSchema),
    async (c) => {
      if (!multiProjectRoot) {
        return c.json(
          errorBody(
            'permission-denied',
            'Project creation is not available in single-project mode',
          ),
          403,
        );
      }

      const params = c.req.valid('json');

      const user = c.get('user');
      const { prefix, failures, warnings } = await directory.create(
        params,
        actorOf(user),
        PERMIT_ALL,
        { name: user.name, email: user.email },
      );
      // The project's path stays on the server.
      return c.json(
        {
          prefix,
          name: params.name,
          category: params.category || undefined,
          description: params.description || undefined,
          failures,
          warnings,
        },
        201,
      );
    },
  );

  /**
   * @swagger
   * /api/projects/clone:
   *   post:
   *     summary: Clone a project from a git repository
   *     description: Clones a git repo and registers discovered projects
   */
  router.post(
    '/clone',
    requireRole(UserRole.Editor),
    zValidator('json', cloneProjectSchema),
    async (c) => {
      if (!multiProjectRoot) {
        return c.json(
          errorBody(
            'permission-denied',
            'Project cloning is not available in single-project mode',
          ),
          403,
        );
      }

      const { url } = c.req.valid('json');

      const result = await directory.clone(url, PERMIT_ALL);

      if (result.projects.length === 0) {
        return c.json(
          errorBody(
            'conflict',
            'All projects in the cloned repository already exist',
            { skippedDuplicates: result.skippedDuplicates },
          ),
          409,
        );
      }

      return c.json(result, 201);
    },
  );

  return router;
}
