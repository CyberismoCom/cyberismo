// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { ssgParams } from 'hono/ssg';
import { resourceName, resourceNameToString } from '@cyberismo/data-handler';
import type { AppContext, ResourceValidationResponse } from '../../types.js';
import { UserRole } from '../../types.js';
import { resourceParamsSchema } from '../../common/validationSchemas.js';
import { zValidator } from '../../middleware/zvalidator.js';
import {
  validateResourceParamsSchema,
  prefixIdentifierParamsSchema,
  skillPreviewBodySchema,
  updateOperationBodySchema,
  workflowGraphQuerySchema,
} from './schema.js';
import { requireRole } from '../../middleware/auth.js';

const router = new Hono();

/**
 * @swagger
 * /api/resources/tree:
 *   get:
 *     summary: Returns a complete tree structure of all project resources
 *     description: Returns a hierarchical tree of all resources including their full data from showResource calls
 *     responses:
 *       200:
 *        description: Tree structure containing all resources with their complete data
 *       500:
 *         description: project_path not set or other internal error
 */
router.get('/tree', requireRole(UserRole.Reader), async (c) => {
  const ws = c.get('ws');

  const tree = await ws.resources.tree();
  return c.json(tree);
});

/**
 * @swagger
 * /api/resources/{prefix}/{type}/{identifier}/validate:
 *   get:
 *     summary: Validates a single resource
 *     description: Returns validation errors for a specific resource
 *     parameters:
 *       - in: path
 *         name: prefix
 *         required: true
 *         schema:
 *           type: string
 *         description: Prefix of the resource
 *       - in: path
 *         name: type
 *         required: true
 *         schema:
 *           type: string
 *         description: Resource type (e.g., 'cardTypes', 'fieldTypes')
 *       - in: path
 *         name: identifier
 *         required: true
 *         schema:
 *           type: string
 *         description: Identifier of the resource
 *     responses:
 *       200:
 *         description: Validation result
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 errors:
 *                   type: array
 *                   description: Validation errors (empty array if valid)
 *                   items:
 *                     type: string
 *                     description: Validation error message
 *       404:
 *         description: Resource not found
 *       500:
 *         description: Internal server error
 */
router.get(
  '/:prefix/:type/:identifier/validate',
  requireRole(UserRole.Reader),
  zValidator('param', validateResourceParamsSchema),
  async (c) => {
    const ws = c.get('ws');
    const resourceParams = c.req.valid('param');

    const response: ResourceValidationResponse = {
      errors: await ws.resources.validate(resourceNameToString(resourceParams)),
    };
    return c.json(response);
  },
);

router.delete(
  '/:prefix/:type/:identifier',
  requireRole(UserRole.Admin),
  zValidator('param', resourceParamsSchema),
  async (c) => {
    const ws = c.get('ws');
    const resourceParams = c.req.valid('param');
    await ws.resources.remove(
      resourceNameToString(resourceParams),
      resourceParams.type,
    );
    return c.json({
      message: 'Resource deleted',
    });
  },
);

/**
 * @swagger
 * /api/resources/{prefix}/workflows/{identifier}/graph:
 *   get:
 *     summary: Render the state-machine graph for a workflow
 *     description: Returns a base64-encoded sanitized SVG of the workflow's
 *                  state-machine diagram, rendered with the built-in
 *                  workflow graph model and view. When the optional `card`
 *                  query parameter is provided, the diagram highlights
 *                  that card's current workflowState.
 *     parameters:
 *       - in: path
 *         name: prefix
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: identifier
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: card
 *         required: false
 *         schema:
 *           type: string
 *         description: Card key whose current workflowState should be
 *                      highlighted in the rendered diagram.
 *     responses:
 *       200:
 *         description: Rendered diagram
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 svg:
 *                   type: string
 *                   description: Base64-encoded SVG document.
 *       400:
 *         description: Invalid path parameters
 *       404:
 *         description: Workflow or card not found
 *       500:
 *         description: Server error
 */
router.get(
  '/:prefix/workflows/:identifier/graph',
  requireRole(UserRole.Reader),
  ssgParams(async (c: AppContext) => {
    const workflows = await c.get('ws').resources.list('workflows');
    return workflows.map((name) => {
      const { prefix, identifier } = resourceName(name);
      return { prefix, identifier };
    });
  }),
  zValidator('param', prefixIdentifierParamsSchema),
  zValidator('query', workflowGraphQuerySchema),
  async (c) => {
    const ws = c.get('ws');
    const { prefix, identifier } = c.req.valid('param');
    const { card } = c.req.valid('query');
    const workflowName = `${prefix}/workflows/${identifier}`;
    // One consistency window, so the highlighted state matches the diagram
    // even if the card is being transitioned concurrently.
    const svg = await ws.consistent(async () => {
      await ws.resources.show(workflowName, 'workflows');
      const currentState = card
        ? (await ws.cards.details(card)).metadata?.workflowState
        : undefined;
      return ws.queries.runWorkflowGraph(workflowName, { currentState });
    });
    return c.json({ svg });
  },
);

/**
 * @swagger
 * /api/resources/{prefix}/skills/{identifier}/preview:
 *   post:
 *     summary: Render a skill's instructions for the configuration editor
 *     description: Applies Handlebars templating to the skill content and
 *                  returns the rendered markdown. For template skills the
 *                  logic program in query.lp is executed first and its result
 *                  is used as the template context. Unlike the MCP get_skill
 *                  tool, the skill does not need to be enabled by the logic
 *                  programs. Pass skillContent and/or skillQuery to render
 *                  unsaved editor content instead of what is stored on disk.
 *     parameters:
 *       - in: path
 *         name: prefix
 *         required: true
 *         schema:
 *           type: string
 *       - in: path
 *         name: identifier
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               skillContent:
 *                 type: string
 *                 description: Unsaved skill.md content to render.
 *               skillQuery:
 *                 type: string
 *                 description: Unsaved query.lp content to run.
 *               cardKey:
 *                 type: string
 *                 description: Card context for a card-specific skill.
 *     responses:
 *       200:
 *         description: Rendered instructions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 instructions:
 *                   type: string
 *                   description: The rendered skill content as markdown.
 *       400:
 *         description: Invalid path parameters, a query that is not a valid
 *                      logic program (code `logic-invalid`), or a template
 *                      that does not render
 *       404:
 *         description: Skill or card not found
 *       422:
 *         description: The query has no total answer (code `logic-non-total`)
 *       500:
 *         description: The project's stored logic programs fail to parse or
 *                      ground (code `logic-internal`)
 *       503:
 *         description: The logic backend cannot answer now (code
 *                      `logic-unavailable`); retry after the Retry-After
 *                      header's seconds
 */
router.post(
  '/:prefix/skills/:identifier/preview',
  requireRole(UserRole.Admin),
  zValidator('param', prefixIdentifierParamsSchema),
  zValidator('json', skillPreviewBodySchema),
  async (c) => {
    const ws = c.get('ws');
    const { prefix, identifier } = c.req.valid('param');
    const { cardKey, skillContent, skillQuery } = c.req.valid('json');
    const skillName = `${prefix}/skills/${identifier}`;
    // Unlike the MCP `get_skill` tool, the preview does not require the skill
    // to be enabled; unsaved editor content is rendered when given.
    const instructions = await ws.resources.skillPreview(skillName, {
      cardKey,
      skillContent,
      skillQuery,
    });
    return c.json({ instructions });
  },
);

router.post(
  '/:prefix/:type/:identifier/operation',
  requireRole(UserRole.Admin, [UserRole.Connector]),
  zValidator('param', resourceParamsSchema),
  zValidator('json', updateOperationBodySchema),
  async (c) => {
    const ws = c.get('ws');
    const resourceParams = c.req.valid('param');
    const { updateKey, operation } = c.req.valid('json');

    await ws.changes.apply({
      kind: 'edit',
      target: resourceParams,
      updateKey,
      operation,
    });
    return c.json({ message: 'Updated' });
  },
);

export default router;
