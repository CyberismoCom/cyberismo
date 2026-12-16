// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import {
  AttachmentNotFoundError,
  demand,
  linkEnds,
  linkHolder,
  requirementOf,
  type Workspace,
} from '@cyberismo/data-handler';
import {
  getCardContent,
  getCardData,
  getCardSource,
  getProjectInfo,
} from './mapping.js';
import { exportedKeys } from '../../export.js';
import { isSSGContext, ssgParams } from 'hono/ssg';
import type { AppContext } from '../../types.js';
import { zValidator } from '../../middleware/zvalidator.js';
import {
  attachmentParamSchema,
  cardKeyParamSchema,
  createLinkSchema,
  editContentSchema,
  editFieldSchema,
  moveCardSchema,
  transitionSchema,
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
router.get('/', async (c) => {
  const ws = c.get('ws');

  const response = await getProjectInfo(ws);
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
 *       revremark:
 *         type: string
 *       description: Revision remark of the exported PDF (optional)
 *       showMetadata:
 *         type: boolean
 *       description: Whether to show each card's metadata table (optional, defaults to true)
 *       tocLevels:
 *         type: integer
 *       description: Section levels in the table of contents, 1 to 5 (optional, defaults to 5)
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
  zValidator('json', exportCardPdfSchema),
  async (c) => {
    const ws = c.get('ws');
    const body = (await c.req.json()) as ExportCardPdfRequestBody;
    const { pdf } = await ws.export.pdf({
      cardKey: body.cardKey,
      title: body.title,
      name: body.name,
      recursive: body.exportChildCards,
      includeHidden: body.includeHidden,
      showMetadata: body.showMetadata,
      tocLevels: body.tocLevels,
      version: body.version,
      revremark: body.revremark,
    });
    return new Response(pdf, {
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
 *     summary: Returns the views of many cards from one card query, without content.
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
 *         description: Object of card key to CardViewResult (see @cyberismo/model) - the card query result with each field's isEditable, the transitions from the card's state, its parent, children and attachments.
 *       400:
 *         description: Missing keys or more than 100 keys.
 */
router.post('/batch', zValidator('json', cardBatchSchema), async (c) => {
  const { keys } = c.req.valid('json');
  // One solve for many cards; keys the project does not hold are left out.
  return c.json(await c.get('ws').cards.views(keys));
});

const cardKeyParams = ssgParams(async (c: AppContext) => {
  const ws = c.get('ws');
  const opts = c.get('tree');
  const keys = await exportedKeys(ws, opts);
  return [...keys].map((key) => ({ key }));
});

/**
 * @swagger
 * /api/cards/{key}:
 *   get:
 *     summary: Returns the view of a specific card.
 *     description: The key parameter is the unique identifier ("cardKey") of the card. The response holds the calculated card data only; use /content for the rendered content and /source for the stored card.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     responses:
 *       200:
 *         description: In the app, a CardViewResult (see @cyberismo/model) - the card query result with each field's isEditable, the transitions from the card's state, its parent, children and attachments. On the static site, the card query result, QueryResult<'card'>.
 *       400:
 *        description: No search key
 *       404:
 *        description: Card not found with given key
 *       500:
 *         description: project_path not set.
 */
router.get(
  '/:key',
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(await getCardData(c.get('ws'), key, isSSGContext(c)));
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
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(
      await getCardContent(c.get('ws'), key, isSSGContext(c), c.get('tree')),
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
  cardKeyParams,
  zValidator('param', cardKeyParamSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    return c.json(await getCardSource(c.get('ws'), key, isSSGContext(c)));
  },
);

/**
 * @swagger
 * /api/cards/{key}/content:
 *   put:
 *     summary: Replaces the AsciiDoc content of a card
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               content:
 *                 type: string
 *     responses:
 *       204:
 *         description: Content replaced. No body; read the card with GET /api/cards/{key}.
 *       400:
 *         description: Invalid request body, or the content cannot be edited.
 *       404:
 *         description: Card not found with given key
 */
router.put(
  '/:key/content',
  zValidator('param', cardKeyParamSchema),
  zValidator('json', editContentSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key } = c.req.valid('param');
    const { content } = c.req.valid('json');

    await (await ws.cardsOf(key)).edit(key, content);
    return c.body(null, 204);
  },
);

/**
 * @swagger
 * /api/cards/{key}/fields:
 *   patch:
 *     summary: Changes a metadata field of a card
 *     description: Setting a custom field to null or an empty string clears it.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [field, value]
 *             additionalProperties: false
 *             properties:
 *               field:
 *                 type: string
 *                 description: Name of the field
 *               value:
 *                 description: New value; a string, number, boolean, array of strings or null
 *                 nullable: true
 *                 oneOf:
 *                   - type: string
 *                   - type: number
 *                   - type: boolean
 *                   - type: array
 *                     items:
 *                       type: string
 *     responses:
 *       204:
 *         description: Field changed. No body; read the card with GET /api/cards/{key}.
 *       400:
 *         description: Invalid request body, or the value is not valid for the field.
 *       404:
 *         description: Card not found with given key
 */
router.patch(
  '/:key/fields',
  zValidator('param', cardKeyParamSchema),
  zValidator('json', editFieldSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key } = c.req.valid('param');

    const { field, value } = c.req.valid('json');

    await (await ws.cardsOf(key)).editField(key, field, value);
    return c.body(null, 204);
  },
);

/**
 * @swagger
 * /api/cards/{key}/transition:
 *   post:
 *     summary: Transitions a card to a new workflow state
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               transition:
 *                 type: string
 *                 description: Name of the workflow transition to do
 *     responses:
 *       204:
 *         description: Card transitioned. No body; read the card with GET /api/cards/{key}.
 *       400:
 *         description: Invalid request body, or the transition is not possible.
 *       404:
 *         description: Card not found with given key
 */
router.post(
  '/:key/transition',
  zValidator('param', cardKeyParamSchema),
  zValidator('json', transitionSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key } = c.req.valid('param');
    const { transition } = c.req.valid('json');

    await ws.cards.transition(key, transition);
    return c.body(null, 204);
  },
);

/**
 * @swagger
 * /api/cards/{key}/move:
 *   post:
 *     summary: Moves a card under a parent, optionally to a position
 *     description: Moving a card to its own parent only changes its position.
 *     parameters:
 *       - name: key
 *         in: path
 *         required: true
 *         description: Card key (string)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               parent:
 *                 type: string
 *                 description: New parent card; 'root' for the root of the card's own container, or 'root:project' / 'root:<template>'
 *               index:
 *                 type: integer
 *                 description: Position among the new siblings; 0 is first. Last if left out.
 *     responses:
 *       204:
 *         description: Card moved. No body; read the card with GET /api/cards/{key}.
 *       400:
 *         description: Invalid request body, or the card cannot be moved there.
 *       404:
 *         description: Card not found with given key
 */
router.post(
  '/:key/move',
  zValidator('param', cardKeyParamSchema),
  zValidator('json', moveCardSchema),
  async (c) => {
    const ws = c.get('ws');
    const { key } = c.req.valid('param');
    const { parent, index } = c.req.valid('json');

    await (await ws.cardsOf(key)).move(key, parent, index);
    return c.body(null, 204);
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
router.delete('/:key', async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  if (!key) {
    return c.text('No search key', 400);
  }

  await (await ws.cardsOf(key)).remove(key);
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
 *       404:
 *         description: The parent card is not a project card
 *       500:
 *         description: project_path not set
 */
router.post('/:key', async (c) => {
  const key = c.req.param('key');
  if (!key) {
    return c.text('No search key', 400);
  }

  const body = await c.req.json();
  if (!body.template) {
    return c.text('template is required', 400);
  }

  const result = await c
    .get('ws')
    .cards.create(body.template, key === 'root' ? undefined : key);
  if (result.length === 0) {
    throw new Error('No cards created');
  }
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
 *         description: The user may not change the project's cards (cards.write).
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
  zValidator('param', cardKeyParamSchema),
  zValidator('json', runActionSchema),
  async (c) => {
    const { key } = c.req.valid('param');
    const { programs } = c.req.valid('json');
    return c.json(await c.get('ws').cards.runAction(key, programs));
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
router.post('/:key/attachments', async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  // Refused before the body is read: it is held in memory whole, and
  // addAttachments would refuse only once it all had been.
  const cards = await ws.cardsOf(key);
  demand(c.get('permits'), requirementOf(cards.addAttachments)!);

  const formData = await c.req.formData();
  const files = formData.getAll('files');
  if (!files || files.length === 0) {
    return c.json({ error: 'No files uploaded' }, 400);
  }

  const attachments = await Promise.all(
    files
      .filter((file) => file instanceof File)
      .map(async (file) => ({
        name: file.name,
        buffer: Buffer.from(await file.arrayBuffer()),
      })),
  );
  await cards.addAttachments(key, attachments);
  return c.json({
    message: 'Attachments uploaded successfully',
    files: attachments.map(({ name }) => name),
  });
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
router.delete('/:key/attachments/:filename', async (c) => {
  const ws = c.get('ws');
  const { key, filename } = c.req.param();

  await (await ws.cardsOf(key)).removeAttachment(key, filename);
  return c.json({ message: 'Attachment removed successfully' });
});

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
 *       404:
 *         description: Card not found with given key
 *       500:
 *         description: Server error
 */
router.post('/:key/parse', async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  const { content } = await c.req.json();

  if (content == null) {
    return c.json({ error: 'Content is required' }, 400);
  }

  const rendered = await ws.render.card(key, { content, mermaid: 'html' });
  return c.json({ adocContent: rendered.content, parts: rendered.parts });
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
router.post('/:key/links', zValidator('json', createLinkSchema), async (c) => {
  const ws = c.get('ws');
  const key = c.req.param('key');
  const { toCard, linkType, description, direction } = c.req.valid('json');

  const [source, destination] = linkEnds(key, {
    target: toCard,
    linkType,
    direction,
  });
  await (
    await ws.cardsOf(linkHolder(source, destination))
  ).addLink(source, destination, linkType, description, direction);
  return c.json({ message: 'Link created successfully' });
});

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
  zValidator('json', removeLinkSchema),
  async (c) => {
    const ws = c.get('ws');
    const key = c.req.param('key');
    const { toCard, linkType, description, direction } = c.req.valid('json');

    const [source, destination] = linkEnds(key, {
      target: toCard,
      linkType,
      direction,
    });
    await (
      await ws.cardsOf(linkHolder(source, destination))
    ).removeLink(source, destination, linkType, description, direction);
    return c.json({ message: 'Link removed successfully' });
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
router.put('/:key/links', zValidator('json', updateLinkSchema), async (c) => {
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

  const previous = {
    target: previousToCard,
    linkType: previousLinkType,
    direction: previousDirection,
    linkDescription: previousDescription,
  };
  // The facade of the card the link is stored on now.
  await (
    await ws.cardsOf(linkHolder(...linkEnds(key, previous)))
  ).editLink(key, previous, {
    target: toCard,
    linkType,
    direction,
    linkDescription: description,
  });
  return c.json({ message: 'Link updated successfully' });
});

// The editor used to encode the links it inserted to non-image attachments
// twice, so a saved link to `my report.pdf` asks for
// `my%20report.pdf`. A name is looked up as asked first, so one that really
// holds `%` is served, and decoded once more only if nothing matches.
async function findAttachment(ws: Workspace, key: string, name: string) {
  try {
    return {
      filename: name,
      attachmentResponse: await ws.cards.attachment(key, name),
    };
  } catch (error) {
    const decoded = decodeOnce(name);
    if (!(error instanceof AttachmentNotFoundError) || decoded === name) {
      throw error;
    }
    return {
      filename: decoded,
      attachmentResponse: await ws.cards.attachment(key, decoded),
    };
  }
}

function decodeOnce(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

// A header value must be Latin-1, and a file name need not be: a macOS
// screenshot's has a narrow no-break space. The quoted name keeps printable
// ASCII only; filename* (RFC 6266, RFC 8187) carries the name exactly.
function contentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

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
  zValidator('param', attachmentParamSchema),
  async (c) => {
    const ws = c.get('ws');
    // Hono has already decoded the parameter.
    const { key, attachment } = c.req.valid('param');

    const { filename, attachmentResponse } = await findAttachment(
      ws,
      key,
      attachment,
    );
    return new Response(attachmentResponse.fileBuffer, {
      headers: {
        'Content-Type': attachmentResponse.mimeType,
        'Content-Disposition': contentDisposition(filename),
        'Cache-Control': 'no-store',
      },
    });
  },
);
export default router;
