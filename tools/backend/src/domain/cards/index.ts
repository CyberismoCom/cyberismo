// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import * as cardService from './service.js';
import { isSSGContext, ssgParams } from 'hono/ssg';
import type { AppContext } from '../../types.js';
import { UserRole } from '../../types.js';
import { requireRole } from '../../middleware/auth.js';
import { zValidator } from '../../middleware/zvalidator.js';
import {
  attachmentParamSchema,
  cardKeyParamSchema,
  createLinkSchema,
  removeLinkSchema,
  updateLinkSchema,
  exportCardPdfSchema,
  cardBatchSchema,
  runActionSchema,
  type ExportCardPdfRequestBody,
} from './schema.js';

const router = new Hono();

/**
 * @swagger
 * /api/cards:
 *   get:
 *     summary: Returns a list of all cards and their children in the defined project.
 *     description: List of cards does not include the content of the cards, only basic metadata. Use the /api/cards/{key} endpoint to get the content of a specific card.
 *     responses:
 *       200:
 *         description: Object containing the project cards. See definitions.ts/Card for the structure.
 *       400:
 *         description: Error in reading project details.
 *       500:
 *         description: project_path not set.
 */
router.get('/', requireRole(UserRole.Reader), async (c) => {
  const ws = c.get('ws');

  const response = await cardService.getProjectInfo(ws);
  return c.json(response);
});

/**
 * @swagger
 * /api/cards/export-pdf:
 *   post:
 *     summary: Export a card as a PDF
 *     description: Exports the specified card as a PDF
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *    requestBody:
 *      content:
 *       application/json:
 *        schema:
 *        type: object
 *       properties:
 *        title:
 *         type: string
 *       description: Title of the exported PDF
 *       name:
 *         type: string
 *       description: Name of the exported PDF
 *       exportChildCards:
 *         type: boolean
 *       description: Whether to export child cards
 *       includeHidden:
 *         type: boolean
 *       description: Whether to export hidden cards too, left out of the table of contents (optional)
 *       version:
 *         type: string
 *       description: Version of the exported PDF (optional)
 *     responses:
 *       200:
 *         description: Card exported successfully
 *       400:
 *         description: Missing or invalid parameters.
 *       500:
 *         description: project_path not set
 */
router.post(
  '/export-pdf',
  requireRole(UserRole.Reader),
  zValidator('json', exportCardPdfSchema),
  async (c) => {
    const ws = c.get('ws');
    const body = (await c.req.json()) as ExportCardPdfRequestBody;
    const result = await cardService.exportCard(ws, {
      cardKey: body.cardKey,
      title: body.title,
      name: body.name,
      recursive: body.exportChildCards,
      includeHidden: body.includeHidden,
      showMetadata: body.showMetadata,
      tocLevels: body.tocLevels,
      version: body.version,
    });
    return new Response(result, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'no-store',
      },
    });
  },
);

/**
 * @swagger
 * /api/cards/batch:
 *   post:
 *     summary: Returns the card query results of many cards in one solve.
 *     description: Keys the project does not hold are left out of the response. Not served on the static site.
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               keys:
 *                 type: array
 *                 items:
 *                   type: string
 *                 minItems: 1
 *                 maxItems: 100
 *     responses:
 *       200:
 *         description: Object of card key to QueryResult<'card'>.
 *       400:
 *         description: Missing keys or more than 100 keys.
 */
router.post(
  '/batch',
  requireRole(UserRole.Reader),
  zValidator('json', cardBatchSchema),
  async (c) => {
    const { keys } = c.req.valid('json');
    return c.json(await cardService.getCardBatch(c.get('ws'), keys));
  },
);

const cardKeyParams = ssgParams(async (c: AppContext) => {
  const ws = c.get('ws');
  const opts = c.get('tree');
  const cards = await cardService.findAllCards(ws, opts);
  return cards.map((card) => ({ key: card.key }));
});

/**
 * @swagger
 * /api/cards/{key}:
 *   get:
 *     summary: Returns the card query result of a specific card.
 *     description: The key parameter is the unique identifier ("cardKey") of the card. The response holds the calculated card data only; use /content for the rendered content and /source for the stored card.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     responses:
 *       200:
 *         description: The card query result. See QueryResult<'card'> in @cyberismo/model.
 *       400:
 *        description: No search key
 *       404:
 *        description: Card not found with given key
 *       500:
 *         description: project_path not set.
 */
router.get(
  '/:key',
  requireRole(UserRole.Reader),
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(
      await cardService.getCardData(c.get('ws'), key, isSSGContext(c)),
    );
  },
);

/**
 * @swagger
 * /api/cards/{key}/content:
 *   get:
 *     summary: Returns the content of a specific card as AsciiDoc with its macros evaluated.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     responses:
 *       200:
 *         description: Object with adocContent, the AsciiDoc in which each
 *           interactive macro is a part reference, and parts, the parts by id.
 *       400:
 *        description: No search key
 *       404:
 *        description: Card not found with given key
 */
router.get(
  '/:key/content',
  requireRole(UserRole.Reader),
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(
      await cardService.getCardContent(
        c.get('ws'),
        key,
        isSSGContext(c),
        c.get('tree'),
      ),
    );
  },
);

/**
 * @swagger
 * /api/cards/{key}/source:
 *   get:
 *     summary: Returns a specific card as stored, with its unevaluated content, metadata and attachments.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     responses:
 *       200:
 *         description: The stored card. See Card in @cyberismo/model.
 *       400:
 *        description: No search key
 *       404:
 *        description: Card not found with given key
 */
router.get(
  '/:key/source',
  requireRole(UserRole.Reader),
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(
      await cardService.getCardSource(c.get('ws'), key, isSSGContext(c)),
    );
  },
);

/**
 * @swagger
 * /api/cards/{key}:
 *   patch:
 *     summary: Make changes to a card
 *     description: The key parameter is the unique identifier ("cardKey") of the card.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *       - name: content
 *         in: body
 *         required: false
 *         description: New asciidoc content for the card. Must be a string.
 *       - name: metadata
 *         in: body
 *         type: object
 *         required: false
 *         description: New metadata for the card. Must be an object with key-value pairs. Setting a custom field to null or an empty string clears it.
 *     responses:
 *       200:
 *         description: The updated card query result, same as GET.
 *       207:
 *         description: Partial success. some updates failed, some succeeded. Returns card object with successful updates.
 *       400:
 *         description: Error. Card not found, all updates failed etc. Error message in response body.
 *       500:
 *         description: project_path not set.
 */
router.patch(
  '/:key',
  requireRole(UserRole.Editor),
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key } = c.req.valid('param');

    const body = await c.req.json();

    await cardService.updateCard(ws, key, body);
    return c.json(await cardService.getCardData(ws, key, isSSGContext(c)));
  },
);

/**
 * @swagger
 * /api/cards/{key}:
 *   delete:
 *      summary: Delete a card
 *      description: The key parameter is the unique identifier ("cardKey") of the card.
 *      parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *
 *     responses:
 *       204:
 *         description: Card deleted successfully.
 *       400:
 *         description: Error. Card not found. Error message in response body.
 *       500:
 *         description: project_path not set.
 */
router.delete('/:key', requireRole(UserRole.Editor), async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  if (!key) {
    return c.text('No search key', 400);
  }

  await cardService.deleteCard(ws, key);
  return new Response(null, { status: 204 });
});

/**
 * @swagger
 * /api/cards/{key}:
 *   post:
 *     summary: Create a new card
 *     description: Creates a new card using the specified template. If key is 'root', creates at root level.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *       - name: template
 *         in: body
 *         required: true
 *         description: Template to use for creating the card
 *     responses:
 *       200:
 *         description: Card created successfully
 *       400:
 *         description: Error creating card or missing template
 *       500:
 *         description: project_path not set
 */
router.post('/:key', requireRole(UserRole.Editor), async (c) => {
  const key = c.req.param('key');
  if (!key) {
    return c.text('No search key', 400);
  }

  const body = await c.req.json();
  if (!body.template) {
    return c.text('template is required', 400);
  }

  const result = await cardService.createCard(c.get('ws'), body.template, key);
  return c.json(result);
});

/**
 * @swagger
 * /api/cards/{key}/action:
 *   post:
 *     summary: Run an action's logic programs on a card
 *     description: The programs run in order as one write; each one is solved, then its effects are checked and applied to cards. actionCard/1 is the card in every program. A check refusal or logic error in the first program is returned as it is, with `details.applied` false, as nothing was applied. Any later failure, while applying an effect or in a later program, returns the status of its cause (below) with `details.program` and `details.effect` (the failing effect, if any). Without autocommit, the effects applied before the failure stay applied.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - programs
 *             properties:
 *               programs:
 *                 type: array
 *                 items:
 *                   type: string
 *                   minLength: 1
 *                   maxLength: 65536
 *                 minItems: 1
 *                 maxItems: 20
 *     responses:
 *       200:
 *         description: Object with created, the cards created in creation order (key and title).
 *       400:
 *         description: Invalid request, a program that is not a valid logic
 *                      program (code `logic-invalid`), or an effect refused by
 *                      the check.
 *       403:
 *         description: The user does not have the Editor role.
 *       404:
 *         description: Card not found with given key
 *       422:
 *         description: A program has no total answer (code `logic-non-total`).
 *       500:
 *         description: The project's stored logic programs fail to parse or
 *                      ground (code `logic-internal`).
 *       503:
 *         description: The logic backend cannot answer now (code
 *                      `logic-unavailable`); retry after the Retry-After
 *                      header's seconds. Without `details.applied` false
 *                      or `details.program`, it failed when the write
 *                      completed, and the effects may have been applied.
 */
router.post(
  '/:key/action',
  requireRole(UserRole.Editor),
  zValidator('param', cardKeyParamSchema),
  zValidator('json', runActionSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    const { programs } = c.req.valid('json');
    return c.json(await cardService.runAction(c.get('ws'), key, programs));
  },
);

/**
 * @swagger
 * /api/cards/{key}/attachments:
 *   post:
 *     summary: Upload attachments to a card
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file:
 *                 type: array
 *                 items:
 *                   type: string
 *                   format: binary
 *     responses:
 *       200:
 *         description: Attachments uploaded successfully
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.post('/:key/attachments', requireRole(UserRole.Editor), async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');

  const formData = await c.req.formData();
  const files = formData.getAll('files');
  if (!files || files.length === 0) {
    return c.json({ error: 'No files uploaded' }, 400);
  }

  const result = await cardService.uploadAttachments(ws, key, files as File[]);
  return c.json(result);
});

/**
 * @swagger
 * /api/cards/{key}/attachments/{filename}:
 *   delete:
 *     summary: Remove an attachment from a card
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *       - name: filename
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Attachment removed successfully
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.delete(
  '/:key/attachments/:filename',
  requireRole(UserRole.Editor),
  async (c) => {
    const ws = c.get('ws');
    const { key, filename } = c.req.param();

    const result = await cardService.removeAttachment(ws, key, filename);
    return c.json(result);
  },
);

/**
 * @swagger
 * /api/cards/{key}/parse:
 *   post:
 *     summary: Parse card content
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               content:
 *                 type: string
 *     responses:
 *       200:
 *         description: Object with adocContent, the AsciiDoc in which each
 *           interactive macro is a part reference, and parts, the parts by id.
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.post('/:key/parse', requireRole(UserRole.Reader), async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  const { content } = await c.req.json();

  if (content == null) {
    return c.json({ error: 'Content is required' }, 400);
  }

  const result = await cardService.parseContent(ws, key, content);
  return c.json(result);
});

/**
 * @swagger
 * /api/cards/{key}/links:
 *   post:
 *     summary: Create a link between cards
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               toCard:
 *                 type: string
 *               linkType:
 *                 type: string
 *               description:
 *                 type: string
 *     responses:
 *       200:
 *         description: Link created successfully
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.post(
  '/:key/links',
  requireRole(UserRole.Editor),
  zValidator('json', createLinkSchema),
  async (c) => {
    const ws = c.get('ws');
    const key = c.req.param('key');
    const { toCard, linkType, description, direction } = c.req.valid('json');

    const result = await cardService.createLink(
      ws,
      key,
      toCard,
      linkType,
      direction,
      description,
    );
    return c.json(result);
  },
);

/**
 * @swagger
 * /api/cards/{key}/links:
 *   delete:
 *     summary: Remove a link between cards
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               toCard:
 *                 type: string
 *               linkType:
 *                 type: string
 *               description:
 *                 type: string
 *     responses:
 *       200:
 *         description: Link removed successfully
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.delete(
  '/:key/links',
  requireRole(UserRole.Editor),
  zValidator('json', removeLinkSchema),
  async (c) => {
    const ws = c.get('ws');
    const key = c.req.param('key');
    const { toCard, linkType, description, direction } = c.req.valid('json');

    const result = await cardService.removeLink(
      ws,
      key,
      toCard,
      linkType,
      direction,
      description,
    );
    return c.json(result);
  },
);

/**
 * @swagger
 * /api/cards/{key}/links:
 *   put:
 *     summary: Update a link between cards
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               toCard:
 *                 type: string
 *               linkType:
 *                 type: string
 *               description:
 *                 type: string
 *               direction:
 *                 type: string
 *               previousToCard:
 *                 type: string
 *               previousLinkType:
 *                 type: string
 *               previousDirection:
 *                 type: string
 *               previousDescription:
 *                 type: string
 *     responses:
 *       200:
 *         description: Link updated successfully
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Server error
 */
router.put(
  '/:key/links',
  requireRole(UserRole.Editor),
  zValidator('json', updateLinkSchema),
  async (c) => {
    const ws = c.get('ws');
    const key = c.req.param('key');

    const {
      toCard,
      linkType,
      description,
      direction,
      previousToCard,
      previousLinkType,
      previousDirection,
      previousDescription,
    } = c.req.valid('json');

    const result = await cardService.updateLink(
      ws,
      key,
      toCard,
      linkType,
      direction,
      previousToCard,
      previousLinkType,
      previousDirection,
      description,
      previousDescription,
    );
    return c.json(result);
  },
);

/**
 * @swagger
 * /api/cards/{key}/a/{attachment}:
 *   get:
 *     summary: Returns an attachment file for a specific card.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *       - name: attachment
 *         in: path
 *         required: true
 *         description: file name of the attachment
 *     responses:
 *       200:
 *         description: Attachment object as a file buffer, content-type set to the mime type of the file
 *       400:
 *         description: No search key or card not found with given key
 *       404:
 *         description: Attachment file not found
 *       500:
 *         description: project_path not set.
 */
router.get(
  '/:key/a/:attachment',
  requireRole(UserRole.Reader),
  zValidator('param', attachmentParamSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key, attachment } = c.req.valid('param');
    const filename = decodeURI(attachment);

    const attachmentResponse = await cardService.getAttachment(
      ws,
      key,
      filename,
    );
    return new Response(attachmentResponse.fileBuffer, {
      headers: {
        'Content-Type': attachmentResponse.mimeType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  },
);
export default router;
