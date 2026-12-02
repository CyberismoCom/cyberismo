// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import {
  createCardTypeSchema,
  cardTypeNameParamSchema,
  fieldVisibilityBodySchema,
} from './schema.js';
import { zValidator } from '../../middleware/zvalidator.js';
import { UserRole } from '../../types.js';
import { requireRole } from '../../middleware/auth.js';

const router = new Hono();

/**
 * @swagger
 * /api/cardTypes:
 *   get:
 *     summary: Returns a list of all card types in the defined project.
 *     description: List of card types includes all card types in the project with all their details
 *     responses:
 *       200:
 *        description: Object containing the project card types.
 *       400:
 *         description: Error in reading project details.
 *       500:
 *         description: project_path not set or other internal error
 */
router.get('/', requireRole(UserRole.Reader), async (c) => {
  const ws = c.get('ws');

  const cardTypes = await ws.resources.contents('cardTypes');
  return c.json(cardTypes);
});

/**
 * @swagger
 * /api/cardTypes:
 *   post:
 *     summary: Create a new card type
 *     description: Creates a new card type with the specified workflow
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               cardTypeName:
 *                 type: string
 *               workflowName:
 *                 type: string
 *             required:
 *               - cardTypeName
 *               - workflowName
 *     responses:
 *       200:
 *         description: Card type created successfully
 *       400:
 *         description: Invalid request body
 *       500:
 *         description: Server error
 */
router.post(
  '/',
  requireRole(UserRole.Admin),
  zValidator('json', createCardTypeSchema),
  async (c) => {
    const ws = c.get('ws');
    const { identifier, workflowName } = c.req.valid('json');

    await ws.resources.create(identifier, 'cardTypes', {
      workflow: workflowName,
    });
    return c.json({ message: 'Card type created successfully' });
  },
);

/**
 * @swagger
 * /api/cardTypes/{cardTypeName}/field-visibility:
 *   patch:
 *     summary: Update field visibility for a card type
 *     description: Move a field between visibility groups (always, optional, hidden) and optionally set its position
 *     parameters:
 *       - in: path
 *         name: cardTypeName
 *         required: true
 *         schema:
 *           type: string
 *         description: Full name of the card type (e.g., "prefix/cardTypes/identifier")
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fieldName:
 *                 type: string
 *                 description: Name of the field to update
 *               group:
 *                 type: string
 *                 enum: [always, optional, hidden]
 *                 description: Target visibility group
 *               index:
 *                 type: number
 *                 description: Optional position within the group
 *             required:
 *               - fieldName
 *               - group
 *     responses:
 *       200:
 *         description: Field visibility updated successfully
 *       400:
 *         description: Invalid request
 *       404:
 *         description: Card type not found
 *       500:
 *         description: Server error
 */
router.patch(
  '/:cardTypeName/field-visibility',
  requireRole(UserRole.Admin),
  zValidator('param', cardTypeNameParamSchema),
  zValidator('json', fieldVisibilityBodySchema),
  async (c) => {
    const ws = c.get('ws');
    const { cardTypeName } = c.req.valid('param');
    const { fieldName, group, index } = c.req.valid('json');

    await ws.resources.setFieldVisibility(
      cardTypeName,
      fieldName,
      group,
      index,
    );
    return c.json({ message: 'Field visibility updated successfully' });
  },
);

export default router;
