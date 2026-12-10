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
import { withLogContext } from '@cyberismo/node-common/log';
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
    return c.json({
      projects: listed.map((project) => ({
        ...project,
        actions: allowedActions(
          policy.project(user, project.prefix),
          PROJECT_ACTIONS,
        ),
      })),
      actions,
      multiProject: !!multiProjectRoot,
    } satisfies ProjectList);
  });

  /**
   * @swagger
   * /api/projects:
   *   post:
   *     summary: Create a new project
   *     description: Creates a new project on disk, initializes git, adds default hub
   *     responses:
   *       201:
   *         description: The project's prefix, name, category and
   *           description; failures, the steps that did not happen (the
   *           default hub not added); and warnings, what did not stop the
   *           project from working (a hub not fetched, .gitignore not
   *           written), each with code, message and optional details.
   *       403:
   *         description: Not allowed, or single-project mode
   *       409:
   *         description: A project with the prefix exists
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
    // What creating the project logs carries its prefix.
    const { prefix, failures, warnings } = await withLogContext(
      { project: params.prefix },
      () =>
        directory.create(params, actorOf(user), policy.directory(user), {
          name: user.name,
          email: user.email,
        }),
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
   *     responses:
   *       201:
   *         description: projects, the projects added; skippedDuplicates,
   *           the prefixes already present; and warnings, the cloned
   *           folders skipped (an invalid configuration, a prefix another
   *           cloned folder has), each with code, message and optional
   *           details.
   *       403:
   *         description: Not allowed, or single-project mode
   *       409:
   *         description: All projects in the cloned repository already
   *           exist. details holds skippedDuplicates, the prefixes already
   *           present, and warnings, the cloned folders skipped otherwise.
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
          {
            skippedDuplicates: result.skippedDuplicates,
            warnings: result.warnings,
          },
        ),
        409,
      );
    }

    return c.json(result, 201);
  });

  return router;
}
