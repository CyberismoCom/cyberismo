// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { isSSGContext } from 'hono/ssg';
import type { AppContext } from '../../types.js';
import { UserRole } from '../../types.js';
import { requireRole } from '../../middleware/auth.js';

const router = new Hono();

/**
 * @swagger
 * /api/tree:
 *   get:
 *     summary: Returns a card tree of all cards in the defined project.
 *     description: List of cards displayed in hierarchical format as a tree
 *     responses:
 *       200:
 *        description: Object containing the project cards in tree format. See definitions.ts/Card for the structure.
 *       400:
 *         description: Error in reading project details.
 *       500:
 *         description: project_path not set or other internal error
 */
router.get('/', requireRole(UserRole.Reader), async (c: AppContext) => {
  const ws = c.get('ws');
  const tree = c.get('tree');

  const isSsg = isSSGContext(c);
  // The app filters hidden cards from its navigation tree itself, and shows
  // the way to a hidden card, so it gets them all; a static site holds only
  // the exported cards, so the hidden ones only when they are included.
  const response = await ws.cards.tree({
    context: isSsg ? 'exportedSite' : 'localApp',
    cardKey: tree?.cardKey,
    recursive: tree?.recursive,
    includeHidden: isSsg ? tree?.includeHidden : true,
  });
  return c.json(response);
});

export default router;
