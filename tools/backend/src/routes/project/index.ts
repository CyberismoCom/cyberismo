// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { ActionDeniedError, type Workspace } from '@cyberismo/data-handler';
import { disableSSG } from 'hono/ssg';
import { zValidator } from '../../middleware/zvalidator.js';
import {
  addHubSchema,
  cleanSchema,
  importModuleSchema,
  moduleParamSchema,
  moduleVersionsQuerySchema,
  removeHubSchema,
  renamePrefixSchema,
  updateModuleSchema,
  updateProjectSchema,
} from './schema.js';
import { getHubs, getProject } from './mapping.js';
import { getLogger } from '@cyberismo/node-common/log';

const logger = getLogger({ module: 'modules' });
const router = new Hono();

// Hub data is only refreshed on demand, so a project that has never fetched
// would otherwise show an empty catalogue until the user asks for a refresh.
async function populateHubCache(ws: Workspace) {
  try {
    await ws.modules.ensureModuleListExists();
  } catch (error) {
    if (error instanceof ActionDeniedError) {
      throw error;
    }
    // An unreachable hub must not fail listing the hubs we already know about.
    logger.warn({ err: error }, 'Failed to populate the hub cache');
  }
}

router.get('/', async (c) => {
  const ws = c.get('ws');

  const project = await getProject(ws);
  return c.json(project);
});

/**
 * @swagger
 * /api/project:
 *   patch:
 *     summary: Changes the project settings
 *     description: Sets the name, description, category or git remote URL in one write. The card key prefix is renamed with PUT /api/project/prefix.
 *     responses:
 *       204:
 *         description: Settings changed. No body; read them with GET /api/project.
 *       400:
 *         description: Invalid request body, or a value cannot be used.
 *       403:
 *         description: The user may not change the project's configuration (configuration.write).
 */
router.patch('/', zValidator('json', updateProjectSchema), async (c) => {
  const ws = c.get('ws');
  const updates = c.req.valid('json');

  await ws.settings.update(updates);
  return c.body(null, 204);
});

/**
 * @swagger
 * /api/project/prefix:
 *   put:
 *     summary: Renames the card key prefix of the project
 *     description: The prefix is changed in every card key and resource name of the project. The project is served under the new prefix from then on.
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               cardKeyPrefix:
 *                 type: string
 *                 description: New card key prefix
 *     responses:
 *       200:
 *         description: The new prefix, as `{ cardKeyPrefix }`.
 *       400:
 *         description: Invalid request body, or the prefix cannot be used.
 *       403:
 *         description: The user may not change the project's configuration (configuration.write).
 */
router.put('/prefix', zValidator('json', renamePrefixSchema), async (c) => {
  const ws = c.get('ws');
  const { cardKeyPrefix } = c.req.valid('json');
  await c
    .get('directory')
    .rename(
      ws.settings.prefix,
      cardKeyPrefix,
      ws.actor,
      c.get('permits'),
      ws.identity,
    );
  return c.json({ cardKeyPrefix });
});

router.post('/modules/update', async (c) => {
  const ws = c.get('ws');
  await ws.modules.update({});
  return c.json({ message: 'All modules updated' });
});

router.post(
  '/modules/:module/update',
  zValidator('param', moduleParamSchema),
  zValidator('json', updateModuleSchema),
  async (c) => {
    const ws = c.get('ws');
    const { module } = c.req.valid('param');
    const { range } = c.req.valid('json');
    await ws.modules.update(range ? { module, range } : { module });
    return c.json({ message: 'Module updated' });
  },
);

// These reach the module sources over the network, which an export must not do.
router.get(
  '/modules/versions',
  disableSSG(),
  zValidator('query', moduleVersionsQuerySchema),
  async (c) => {
    const ws = c.get('ws');
    const { module, source } = c.req.valid('query');
    return c.json(
      await ws.modules.listVersions(
        source !== undefined ? { source } : { module: module! },
      ),
    );
  },
);

router.get('/modules/update-plan', disableSSG(), async (c) => {
  const ws = c.get('ws');
  return c.json(await ws.modules.planUpdate({}));
});

// Hub lookups prepare a change to the modules, and may reach the hubs over
// the network, which an export must not do.
router.get('/modules/importable', disableSSG(), async (c) => {
  const ws = c.get('ws');
  await populateHubCache(ws);
  return c.json(await ws.modules.importable(false, true));
});

router.post('/modules', zValidator('json', importModuleSchema), async (c) => {
  const ws = c.get('ws');
  const { source, range } = c.req.valid('json');
  await ws.modules.install(source, range ? { version: range } : undefined);
  return c.json({ message: 'Module imported successfully' });
});

router.delete(
  '/modules/:module',
  zValidator('param', moduleParamSchema),
  async (c) => {
    const ws = c.get('ws');
    const { module } = c.req.valid('param');
    await ws.modules.remove(module);
    return c.json({ message: 'Module removed' });
  },
);

router.get('/hubs', disableSSG(), async (c) => {
  const ws = c.get('ws');
  await populateHubCache(ws);
  const hubs = await getHubs(ws);
  return c.json(hubs);
});

router.post('/hubs', zValidator('json', addHubSchema), async (c) => {
  const ws = c.get('ws');
  const { location } = c.req.valid('json');
  await ws.settings.hubs.add(location);
  // The hub is configured even when it cannot be reached right now; its
  // modules appear once a later refresh succeeds.
  const unreachable = await ws.modules.fetchHubs(true);
  return c.json({ message: 'Hub added', unreachable });
});

router.delete('/hubs', zValidator('query', removeHubSchema), async (c) => {
  const ws = c.get('ws');
  const { location } = c.req.valid('query');
  await ws.settings.hubs.remove(location);
  return c.json({ message: 'Hub removed' });
});

router.post('/hubs/fetch', async (c) => {
  const ws = c.get('ws');
  const unreachable = await ws.modules.fetchHubs(true);
  return c.json({ message: 'Hubs fetched', unreachable });
});

// A non-empty 'failedCards' in the response is a partial success, not an error:
// the command collects per-card failures instead of throwing, so the report of
// what was and was not removed is returned with 200.
router.post('/clean', zValidator('json', cleanSchema), async (c) => {
  const ws = c.get('ws');
  const { dryRun } = c.req.valid('json');
  const result = await ws.clean.run(dryRun);
  return c.json(result);
});

export default router;
