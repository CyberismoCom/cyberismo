// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import {
  readInstanceSettings,
  writeInstanceSettings,
  type InstanceSettingsStore,
} from '@cyberismo/data-handler';
import type { InstanceSettings } from '@cyberismo/model';
import { zValidator } from '../../middleware/zvalidator.js';
import type { AccessPolicy } from '../../auth/policy.js';
import type { AppVars } from '../../types.js';
import { settingsChangeSchema } from './schema.js';

/**
 * The instance settings, for those who may change them.
 * @param seen Told the settings after each change.
 */
export function createSettingsRouter(
  store: InstanceSettingsStore,
  policy: AccessPolicy,
  seen: (settings: InstanceSettings) => void,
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
   */
  router.put('/', zValidator('json', settingsChangeSchema), async (c) => {
    const settings = await writeInstanceSettings(
      store,
      c.req.valid('json'),
      policy.directory(c.get('user')!),
    );
    seen(settings);
    return c.json(settings);
  });

  return router;
}
