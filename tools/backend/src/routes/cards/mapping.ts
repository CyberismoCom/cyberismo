// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Card,
  CardViewResult,
  QueryResult,
  RenderedCardContent,
  Warning,
} from '@cyberismo/model';
import type { Workspace } from '@cyberismo/data-handler';
import { getLogger } from '@cyberismo/node-common/log';
import {
  addExportWarning,
  exportedKeys,
  getCardQueryResult,
} from '../../export.js';
import type { TreeOptions } from '../../types.js';

const logger = getLogger({ module: 'render' });

/** Logs the warnings of an interactive render, which no client is shown. */
export function logRenderWarnings(cardKey: string, warnings?: Warning[]) {
  for (const warning of warnings ?? []) {
    logger.debug({ cardKey, warning }, warning.message);
  }
}

// The card responses differ between the app and the static site, which
// publishes only what its pages read.

/** The card's data for its page: the card view, or the site's card query row. */
export async function getCardData(
  ws: Workspace,
  key: string,
  staticMode: boolean,
): Promise<QueryResult<'card'> | CardViewResult> {
  if (!staticMode) {
    return ws.cards.view(key, { content: false });
  }
  return ws.consistent(async () => {
    // The key reaches the logic program unchecked; details() rejects unknown keys first.
    await ws.cards.details(key);
    // One card query answers every card of the site.
    const [card] = await getCardQueryResult(ws, key);
    // Hidden fields stay off the static site; the card view never shows them.
    return { ...card, fields: card.fields.filter((f) => f.visibility) };
  });
}

/** The card's rendered content; in the static site, xrefs stay inside the site. */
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
      }
    : {};
  const { content, parts, warnings } = await ws.render.card(key, {
    ...site,
    fallback: '',
    mermaid: 'html',
  });
  if (staticMode) {
    for (const warning of warnings ?? []) {
      addExportWarning(ws.settings.prefix, warning);
    }
  } else {
    logRenderWarnings(key, warnings);
  }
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

/** The project's name and prefix with its workflows and card types. */
export async function getProjectInfo(ws: Workspace) {
  return ws.consistent(async () => {
    const { name, prefix } = await ws.settings.info();
    return {
      name,
      prefix,
      workflows: await ws.resources.contents('workflows'),
      cardTypes: await ws.resources.contents('cardTypes'),
    };
  });
}
