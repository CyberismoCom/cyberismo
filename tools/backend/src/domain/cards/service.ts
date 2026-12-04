// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  AttachmentContent,
  Card,
  ExportPdfOptions,
  MetadataContent,
  QueryResult,
  RenderedCardContent,
} from '@cyberismo/model';
import {
  AsciidoctorPdfError,
  linkEnds,
  type LinkEnd,
  type Workspace,
} from '@cyberismo/data-handler';
import { allCards } from './lib.js';
import {
  addExportWarning,
  exportedKeys,
  getCardQueryResult,
} from '../../export.js';
import type { TreeOptions } from '../../types.js';

export async function getCardData(
  ws: Workspace,
  key: string,
  staticMode: boolean,
): Promise<QueryResult<'card'>> {
  return ws.consistent(async () => {
    // The key reaches the logic program unchecked; details() rejects unknown keys first.
    await ws.cards.details(key);
    const card = staticMode
      ? await getCardQueryResult(ws, key)
      : await ws.queries.runQuery('card', { cardKey: key });
    if (card.length !== 1) {
      throw new Error('Query failed. Check card-query syntax');
    }
    // Hidden fields stay off the static site; the card view never shows them.
    const data = staticMode
      ? { ...card[0], fields: card[0].fields.filter((f) => f.visibility) }
      : card[0];
    return data;
  });
}

/** One solve for many cards; keys the project does not hold are left out. */
export async function getCardBatch(
  ws: Workspace,
  keys: string[],
): Promise<Record<string, QueryResult<'card'>>> {
  return ws.consistent(async () => {
    // The keys reach the logic program unchecked; only known ones go through.
    const cardKeys = [...new Set(keys)].filter((key) => ws.cards.has(key));
    // The card query reads an empty list as no list and answers every card.
    if (cardKeys.length === 0) {
      return {};
    }
    const cards = await ws.queries.runQuery('card', { cardKeys });
    return Object.fromEntries(cards.map((card) => [card.key, card]));
  });
}

export async function getCardContent(
  ws: Workspace,
  key: string,
  staticMode: boolean,
  tree?: TreeOptions,
): Promise<RenderedCardContent> {
  // An xref to a card the site does not hold becomes text, and the warning
  // is kept for the export's result.
  const site = staticMode
    ? {
        context: 'exportedSite' as const,
        mode: 'staticSite' as const,
        exported: await exportedKeys(ws, tree),
        onWarning: (message: string) =>
          addExportWarning(ws.settings.prefix, message),
      }
    : {};
  const { content, parts } = await ws.render.card(key, {
    ...site,
    fallback: '',
    mermaid: 'html',
  });
  return { adocContent: content, parts };
}

// The static site publishes no more of the stored card than its card view reads.
type StaticCardSource = Pick<Card, 'key' | 'content' | 'attachments'>;

export async function getCardSource(
  ws: Workspace,
  key: string,
  staticMode: boolean,
): Promise<Card | StaticCardSource> {
  const card = await ws.cards.details(key);
  if (!staticMode) {
    return card;
  }
  return {
    key: card.key,
    content: card.content,
    attachments: card.attachments,
  };
}

export async function getProjectInfo(ws: Workspace) {
  return ws.consistent(async () => {
    const projectResponse = await ws.settings.info();

    const workflowsResponse = await ws.resources.contents('workflows');
    if (!workflowsResponse) {
      throw new Error('No workflows found');
    }

    const cardTypesResponse = await ws.resources.contents('cardTypes');
    if (!cardTypesResponse) {
      throw new Error('No card types found');
    }

    return {
      name: projectResponse.name,
      prefix: projectResponse.prefix,
      workflows: workflowsResponse,
      cardTypes: cardTypesResponse,
    };
  });
}

export async function editCardContent(
  ws: Workspace,
  key: string,
  content: string,
): Promise<void> {
  await ws.cards.edit(key, content);
}

export async function editCardField(
  ws: Workspace,
  key: string,
  field: string,
  value: Exclude<MetadataContent, bigint>,
): Promise<void> {
  await ws.cards.editField(key, field, value);
}

export async function transitionCard(
  ws: Workspace,
  key: string,
  transition: string,
): Promise<void> {
  await ws.cards.transition(key, transition);
}

export async function moveCard(
  ws: Workspace,
  key: string,
  parent: string,
  index?: number,
): Promise<void> {
  await ws.cards.move(key, parent, index);
}

export async function deleteCard(ws: Workspace, key: string) {
  await ws.cards.remove(key);
}

export async function createCard(
  ws: Workspace,
  template: string,
  parentKey?: string,
) {
  const result = await ws.cards.create(
    template,
    parentKey === 'root' ? undefined : parentKey,
  );

  if (result.length === 0) {
    throw new Error('No cards created');
  }
  return result;
}

export async function runAction(
  ws: Workspace,
  key: string,
  programs: string[],
) {
  return ws.cards.runAction(key, programs);
}

export async function uploadAttachments(
  ws: Workspace,
  key: string,
  files: File[],
) {
  const attachments = await Promise.all(
    files
      .filter((file) => file instanceof File)
      .map(async (file) => ({
        name: file.name,
        buffer: Buffer.from(await file.arrayBuffer()),
      })),
  );
  await ws.cards.addAttachments(key, attachments);

  return {
    message: 'Attachments uploaded successfully',
    files: attachments.map(({ name }) => name),
  };
}

export async function removeAttachment(
  ws: Workspace,
  key: string,
  filename: string,
) {
  await ws.cards.removeAttachment(key, filename);
  return { message: 'Attachment removed successfully' };
}

export async function parseContent(
  ws: Workspace,
  key: string,
  content: string,
): Promise<RenderedCardContent> {
  const rendered = await ws.render.card(key, { content, mermaid: 'html' });
  return { adocContent: rendered.content, parts: rendered.parts };
}

export async function createLink(
  ws: Workspace,
  key: string,
  target: string,
  linkType: string,
  direction: 'outbound' | 'inbound' = 'outbound',
  description?: string,
) {
  const [source, destination] = linkEnds(key, { target, linkType, direction });
  await ws.cards.addLink(source, destination, linkType, description, direction);

  return { message: 'Link created successfully' };
}

export async function removeLink(
  ws: Workspace,
  key: string,
  target: string,
  linkType: string,
  direction: 'outbound' | 'inbound' = 'outbound',
  description?: string,
) {
  const [source, destination] = linkEnds(key, { target, linkType, direction });
  await ws.cards.removeLink(
    source,
    destination,
    linkType,
    description,
    direction,
  );
  return { message: 'Link removed successfully' };
}

export async function updateLink(
  ws: Workspace,
  key: string,
  link: LinkEnd,
  changed: LinkEnd,
) {
  await ws.cards.editLink(key, link, changed);
  return { message: 'Link updated successfully' };
}

export async function getAttachment(
  ws: Workspace,
  key: string,
  filename: string,
): Promise<AttachmentContent> {
  return ws.cards.attachment(key, filename);
}

/**
 * Used for exporting cards, thus static mode is assumed
 * @param commandsthe command manager used for the query
 * @param options optional tree query options
 * @returns all cards in a flattened array
 */
export async function findAllCards(
  ws: Workspace,
  options?: TreeOptions,
): ReturnType<typeof allCards> {
  return allCards(ws, options);
}
/**
 * Gets all attachments of the wanted cards, for copying into the static site
 * @param ws the command manager used for the query
 * @param options optional tree query options
 * @returns all attachments for cards returned by the tree query
 */
export async function findRelevantAttachments(
  ws: Workspace,
  options?: TreeOptions,
) {
  const cards = new Set<string>(
    (await allCards(ws, options)).map((c) => c.key),
  );
  return (await ws.cards.attachments())
    .filter(({ card }) => cards.has(card))
    .map(({ card, fileName }) => ({ key: card, fileName }));
}

export async function exportCard(
  ws: Workspace,
  options: ExportPdfOptions,
): Promise<Uint8Array> {
  try {
    return (await ws.export.pdf(options)).pdf;
  } catch (error) {
    // Diagnostics can carry server paths: logged here, never sent.
    if (error instanceof AsciidoctorPdfError) {
      console.error(error.message, error.diagnostics.join('\n'));
    }
    throw error;
  }
}
