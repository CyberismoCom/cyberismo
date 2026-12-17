// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Card,
  CardTransition,
  CardViewField,
  CardViewResult,
  Context,
  QueryResult,
  RenderedContent,
} from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import {
  evaluateContentMacros,
  rewriteAsciidocCardXrefs,
} from '../macros/index.js';
import {
  mermaidBlocksAsHtml,
  withoutMermaidBlocks,
} from '../../shared/utils/mermaid-renderer.js';
import { resourceExists } from '../../shared/utils/resource-utils.js';
import { asciidocToText } from '../../infra/render/asciidoc-text.js';
import { findCard, hasCard } from './read.js';
import { transitionsFrom } from './transition.js';

/** How a card's content is rendered for a view. */
export interface CardContentOptions {
  /** The context the macros run in, except in mode 'text'. */
  context: Context;
  /** 'inject' for the app, 'staticSite' for a site export, or 'text'. */
  mode: 'inject' | 'staticSite' | 'text';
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
   * draws; 'source' (the default) leaves them as they are. Not used in
   * mode 'text'.
   */
  mermaid?: 'html' | 'source';
}

/**
 * The card's content as AsciiDoc for a view: its macros evaluated, then
 * (with mermaid 'html') its mermaid blocks made passthrough, then its xrefs
 * to other cards outside mermaid blocks rewritten into links. Throws if the
 * checkout does not hold the card.
 *
 * Mode 'text' gives the plain text a reader sees on the card page, with no
 * markup, pictures or buttons: the macros run in the 'exportedDocument'
 * context, mermaid blocks are left out, links to cards become their label or
 * title, and the AsciiDoc is converted to text.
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
    context: mode === 'text' ? 'exportedDocument' : context,
    mode,
    fallback,
  });
  const prepared =
    mode === 'text'
      ? withoutMermaidBlocks(evaluated.content)
      : options.mermaid === 'html'
        ? mermaidBlocksAsHtml(evaluated.content)
        : evaluated.content;
  const rewritten = rewriteAsciidocCardXrefs(
    prepared,
    checkout,
    mode,
    onWarning,
    exported,
  );
  return {
    ...evaluated,
    content: mode === 'text' ? await asciidocToText(rewritten) : rewritten,
  };
}

// The transitions from the card's state, each denied one with the reason. A
// card with no state, as a template card has, has none; so has a card whose
// card type or workflow is malformed, or one the project lacks.
function cardTransitions(
  checkout: Checkout,
  card: QueryResult<'card'>,
): CardTransition[] {
  if (!card.workflowState) {
    return [];
  }
  if (!card.cardType || !resourceExists(checkout, card.cardType, 'cardTypes')) {
    return [];
  }
  const cardType = checkout.resources.byType(card.cardType, 'cardTypes').show();
  if (
    !cardType.workflow ||
    !resourceExists(checkout, cardType.workflow, 'workflows')
  ) {
    return [];
  }
  const workflow = checkout.resources
    .byType(cardType.workflow, 'workflows')
    .show();
  const denied = new Map(
    card.deniedOperations.transition.map((item) => [
      item.transitionName,
      item.errorMessage,
    ]),
  );
  return transitionsFrom(workflow.transitions, card.workflowState).map(
    (transition) => ({
      name: transition.name,
      toState: transition.toState,
      toStateCategory: workflow.states.find(
        (state) => state.name === transition.toState,
      )?.category,
      ...(denied.has(transition.name)
        ? { denied: denied.get(transition.name) || 'Denied' }
        : {}),
    }),
  );
}

// The fields, each with whether it can be edited now.
function viewFields(card: QueryResult<'card'>): CardViewField[] {
  const denied = new Set(
    card.deniedOperations.editField.map((item) => item.fieldName),
  );
  return card.fields.map((field) => ({
    ...field,
    isEditable:
      (!field.isCalculated || field.isOverridable) && !denied.has(field.key),
  }));
}

// The view of a card from its card query result, without content.
function viewOf(
  checkout: Checkout,
  card: Card,
  queried: QueryResult<'card'>,
): CardViewResult {
  return {
    ...queried,
    fields: viewFields(queried),
    transitions: cardTransitions(checkout, queried),
    parent: card.parent,
    children: card.children,
    attachments: card.attachments,
  };
}

/**
 * Views of many cards from one card query, without content, by key. Keys
 * the checkout does not hold are left out.
 */
export async function cardViews(
  checkout: Checkout,
  cardKeys: string[],
  context: Context,
): Promise<Record<string, CardViewResult>> {
  // Only held keys reach the logic program.
  const held = [...new Set(cardKeys)].filter((key) => hasCard(checkout, key));
  // The card query reads an empty list as no list and answers every card.
  if (held.length === 0) {
    return {};
  }
  const queried = await checkout.calculationEngine.runQuery('card', context, {
    cardKeys: held,
  });
  return Object.fromEntries(
    queried.map((result) => [
      result.key,
      viewOf(checkout, findCard(checkout, result.key), result),
    ]),
  );
}

/**
 * A project card as a view shows it. Its content is rendered in 'inject'
 * mode unless left out.
 * @throws CardNotFoundError if the project does not hold the card.
 */
export async function cardView(
  checkout: Checkout,
  cardKey: string,
  options: { context: Context; content: boolean },
): Promise<CardViewResult> {
  // Refuses an unknown key before it reaches the logic program.
  const card = findCard(checkout, cardKey);
  const [queried] = await checkout.calculationEngine.runQuery(
    'card',
    options.context,
    { cardKey },
  );
  if (!queried) {
    throw new Error(`The card query gave nothing for card '${cardKey}'`);
  }
  const view = viewOf(checkout, card, queried);
  if (!options.content) {
    return view;
  }
  const rawContent = card.content ?? '';
  const rendered = await renderCardContent(checkout, cardKey, {
    context: options.context,
    mode: 'inject',
    content: rawContent,
  });
  return {
    ...view,
    rawContent,
    renderedContent: rendered.content,
    renderedParts: rendered.parts,
    ...(rendered.error !== undefined ? { renderError: rendered.error } : {}),
  };
}
