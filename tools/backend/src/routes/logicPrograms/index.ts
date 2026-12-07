// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { resourceNameToString } from '@cyberismo/data-handler';

import { zValidator } from '../../middleware/zvalidator.js';
import { resourceParamsWithCard } from '../../common/validationSchemas.js';
import { UserRole } from '../../types.js';
import { requireRole } from '../../middleware/auth.js';

const router = new Hono();

router.get(
  '/:prefix/:type/:identifier',
  requireRole(UserRole.Reader),
  zValidator('param', resourceParamsWithCard),
  async (c) => {
    const ws = c.get('ws');
    const params = c.req.valid('param');
    const logicProgram =
      params.type === 'cards'
        ? await ws.cards.logicProgram(params.identifier)
        : await ws.queries.logicProgram(resourceNameToString(params));
    return c.json({ logicProgram });
  },
);

export default router;
