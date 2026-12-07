// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { zValidator } from '../../middleware/zvalidator.js';
import { allowedActions, type ProjectDirectory } from '@cyberismo/data-handler';
import {
  DIRECTORY_ACTIONS,
  PROJECT_ACTIONS,
  type ProjectList,
} from '@cyberismo/model';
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
   *     description: Returns the projects the user may read with the actions the user may take in each, and the actions the user may take outside any one project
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
    // Projects are created only in multi-project mode.
    const actions = allowedActions(
      policy.directory(user),
      DIRECTORY_ACTIONS,
    ).filter((action) => action !== 'projects.create' || !!multiProjectRoot);
    // readOnly and canCreateProjects stay until the app reads the actions.
    return c.json({
      projects: listed.map((project) => ({
        ...project,
        actions: allowedActions(
          policy.project(user, project.prefix),
          PROJECT_ACTIONS,
        ),
        readOnly: isProjectReadOnly(project.prefix),
      })),
      actions,
      canCreateProjects: actions.includes('projects.create'),
      multiProject: !!multiProjectRoot,
    } satisfies ProjectList & { canCreateProjects: boolean });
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
