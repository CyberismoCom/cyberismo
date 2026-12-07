// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { zValidator } from '../../middleware/zvalidator.js';
import { allows, type ProjectDirectory } from '@cyberismo/data-handler';
import type { AccessPolicy } from '../../auth/policy.js';
import { errorBody } from '../../common/errors.js';
import { actorOf } from '../../middleware/commandManager.js';
import { isProjectReadOnly } from '../../overlay.js';
import { createProjectSchema, cloneProjectSchema } from './schema.js';

export function createProjectsRouter(
  directory: ProjectDirectory,
  policy: AccessPolicy,
  multiProjectRoot?: string,
) {
  const router = new Hono();

  /**
   * @swagger
   * /api/projects:
   *   get:
   *     summary: List available projects
   *     description: Returns the projects the user may read, and whether they may create projects
   *     responses:
   *       200:
   *         description: List of projects
   *       401:
   *         description: Unauthorized
   */
  router.get('/', async (c) => {
    const user = c.get('user');
    const listed = await directory.list((prefix) =>
      policy.project(user, prefix),
    );
    return c.json({
      projects: listed.map((project) => ({
        ...project,
        readOnly: isProjectReadOnly(project.prefix),
      })),
      canCreateProjects:
        !!multiProjectRoot &&
        allows(policy.directory(user), { action: 'projects.create' }),
    });
  });

  /**
   * @swagger
   * /api/projects:
   *   post:
   *     summary: Create a new project
   *     description: Creates a new project on disk, initializes git, adds default hub
   */
  router.post('/', zValidator('json', createProjectSchema), async (c) => {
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
      policy.directory(user),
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
  });

  /**
   * @swagger
   * /api/projects/clone:
   *   post:
   *     summary: Clone a project from a git repository
   *     description: Clones a git repo and registers discovered projects
   */
  router.post('/clone', zValidator('json', cloneProjectSchema), async (c) => {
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

    const result = await directory.clone(url, policy.directory(c.get('user')));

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
  });

  return router;
}
