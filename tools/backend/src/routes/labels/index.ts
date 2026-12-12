// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';

const router = new Hono();

/**
 * @swagger
 * /api/labels:
 *   get:
 *     summary: Returns all unique labels defined in the project.
 *     responses:
 *       200:
 *        description: List of label strings.
 *       500:
 *         description: Internal server error
 */

router.get('/', async (c) => {
  const ws = c.get('ws');
  return c.json(await ws.cards.labels());
});

export default router;
