// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  demand,
  readInstanceSettings,
  writeInstanceSettings,
  type InstanceSettingsStore,
} from '@cyberismo/data-handler';
import { zValidator } from '../../middleware/zvalidator.js';
import type { AccessPolicy } from '../../auth/policy.js';
import type { AppVars } from '../../types.js';
import { settingsChangeSchema } from './schema.js';

// Well above a change of every one of 1000 projects with an announcement
// of the longest kind, which the schema allows; a body beyond it is refused
// unread.
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The instance settings, for those who may change them. */
export function createSettingsRouter(
  store: InstanceSettingsStore,
  policy: AccessPolicy,
) {
  const router = new Hono<{ Variables: AppVars }>();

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
  router.get('/', async (c) => {
    return c.json(
      await readInstanceSettings(store, policy.directory(c.get('user')!)),
    );
  });

  /**
   * @swagger
   * /api/settings:
   *   put:
   *     summary: Change the instance settings
   *     description: Changes the fields given; a null announcement removes it, and a null project resets it. Needs settings.write.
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
    // Who may not change the settings is refused before the body is read.
    async (c, next) => {
      demand(policy.directory(c.get('user')!), { action: 'settings.write' });
      await next();
    },
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json({ error: 'The change is too large' }, 413),
    }),
    zValidator('json', settingsChangeSchema),
    async (c) => {
      const settings = await writeInstanceSettings(
        store,
        c.req.valid('json'),
        policy.directory(c.get('user')!),
      );
      return c.json(settings);
    },
  );

  return router;
}
