// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context, RenderedContent } from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import {
  evaluateContentMacros,
  rewriteAsciidocCardXrefs,
} from '../macros/index.js';
import { mermaidBlocksAsHtml } from '../../shared/utils/mermaid-renderer.js';
import { findCard } from './read.js';

/** How a card's content is rendered for a view. */
export interface CardContentOptions {
  /** The context the macros run in. */
  context: Context;
  /** 'inject' for the app, 'staticSite' for a site export. */
  mode: 'inject' | 'staticSite';
  /** Content to render instead of the stored one, e.g. an unsaved edit. */
  content?: string;
  /** What a failing macro is followed by; the content by default. */
  fallback?: string;
  /**
   * In a site export, the cards it holds: an xref to another card becomes
   * text. Undefined means the whole project.
   */
  exported?: ReadonlySet<string>;
  /** Receives the xref warnings; console.warn by default. */
  onWarning?: (message: string) => void;
  /**
   * 'html' turns mermaid blocks into HTML passthrough blocks that the app
   * draws; 'source' (the default) leaves them as they are.
   */
  mermaid?: 'html' | 'source';
}

/**
 * The card's content as AsciiDoc for a view: its macros evaluated, then
 * (with mermaid 'html') its mermaid blocks made passthrough, then its xrefs
 * to other cards outside mermaid blocks rewritten into links. Throws if the
 * checkout does not hold the card.
 */
export async function renderCardContent(
  checkout: Checkout,
  cardKey: string,
  options: CardContentOptions,
): Promise<RenderedContent> {
  const { context, mode, fallback, exported, onWarning } = options;
  // Refuses an unknown card, also when the content is given.
  const stored = findCard(checkout, cardKey);
  const content = options.content ?? stored.content ?? '';
  const evaluated = await evaluateContentMacros(checkout, content, {
    cardKey,
    context,
    mode,
    fallback,
  });
  const prepared =
    options.mermaid === 'html'
      ? mermaidBlocksAsHtml(evaluated.content)
      : evaluated.content;
  return {
    ...evaluated,
    content: rewriteAsciidocCardXrefs(
      prepared,
      checkout,
      mode,
      onWarning,
      exported,
    ),
  };
}
