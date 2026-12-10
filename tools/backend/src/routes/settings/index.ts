// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  demand,
  PERMIT_READ,
  ProjectNotFoundError,
  readInstanceSettings,
  writeInstanceSettings,
  writeProjectSettings,
  type InstanceSettingsStore,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import { zValidator } from '../../middleware/zvalidator.js';
import type { AccessPolicy } from '../../auth/policy.js';
import type { AppVars } from '../../types.js';
import {
  projectParamSchema,
  projectSettingsChangeSchema,
  settingsChangeSchema,
} from './schema.js';

// A change of one scope is a switch and an announcement of at most 2000
// characters; a body beyond this is refused unread.
const MAX_BODY_BYTES = 16 * 1024;

/** The instance settings, for those who may change them. */
export function createSettingsRouter(
  store: InstanceSettingsStore,
  policy: AccessPolicy,
  directory: ProjectDirectory,
) {
  const router = new Hono<{ Variables: AppVars }>();
  const permitsOf = (user: AppVars['user']) => policy.directory(user!);

  // Who may not change the settings is refused before the body is read.
  const mayChange: MiddlewareHandler<{ Variables: AppVars }> = async (
    c,
    next,
  ) => {
    demand(permitsOf(c.get('user')), { action: 'settings.write' });
    await next();
  };
  const limited = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'The change is too large' }, 413),
  });

  /**
   * @swagger
   * /api/settings:
   *   get:
   *     summary: The instance settings
   *     description: Whether the instance, or each project, is read-only, and their announcements. Needs settings.write.
   *     responses:
   *       200:
   *         description: The instance settings
   *       403:
   *         description: The user may not change the instance settings
   */
  router.get('/', async (c) =>
    c.json(await readInstanceSettings(store, permitsOf(c.get('user')))),
  );

  /**
   * @swagger
   * /api/settings:
   *   put:
   *     summary: Change the instance's own settings
   *     description: Changes the fields given of the instance, not of its projects; a null announcement removes it. Needs settings.write.
   *     responses:
   *       200:
   *         description: The instance settings after the change
   *       400:
   *         description: Invalid change
   *       403:
   *         description: The user may not change the instance settings
   *       413:
   *         description: The change is too large
   */
  router.put(
    '/',
    mayChange,
    limited,
    zValidator('json', settingsChangeSchema),
    async (c) =>
      c.json(
        await writeInstanceSettings(
          store,
          c.req.valid('json'),
          permitsOf(c.get('user')),
        ),
      ),
  );

  /**
   * @swagger
   * /api/settings/projects/{prefix}:
   *   put:
   *     summary: Change a project's settings
   *     description: Changes the fields given of the project; a null announcement removes it. Needs settings.write.
   *     parameters:
   *       - name: prefix
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The instance settings after the change
   *       400:
   *         description: Invalid change
   *       403:
   *         description: The user may not change the instance settings
   *       404:
   *         description: The server has no such project
   *       413:
   *         description: The change is too large
   */
  router.put(
    '/projects/:prefix',
    mayChange,
    limited,
    zValidator('param', projectParamSchema),
    zValidator('json', projectSettingsChangeSchema),
    async (c) => {
      const { prefix } = c.req.valid('param');
      // Settings only for a project there is: none are set up in advance.
      const projects = await directory.list(() => PERMIT_READ);
      if (!projects.some((project) => project.prefix === prefix)) {
        throw new ProjectNotFoundError(prefix);
      }
      return c.json(
        await writeProjectSettings(
          store,
          prefix,
          c.req.valid('json'),
          permitsOf(c.get('user')),
        ),
      );
    },
  );

  /**
   * @swagger
   * /api/settings/projects/{prefix}:
   *   delete:
   *     summary: Reset a project's settings
   *     description: Resets the project to the defaults, also one the server no longer has. Needs settings.write.
   *     parameters:
   *       - name: prefix
   *         in: path
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: The instance settings after the change
   *       403:
   *         description: The user may not change the instance settings
   */
  router.delete(
    '/projects/:prefix',
    mayChange,
    zValidator('param', projectParamSchema),
    async (c) =>
      c.json(
        await writeProjectSettings(
          store,
          c.req.valid('param').prefix,
          null,
          permitsOf(c.get('user')),
        ),
      ),
  );

  return router;
}
