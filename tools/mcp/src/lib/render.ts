// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { convert } from '@asciidoctor/core';
import {
  LogicError,
  LogicUnavailableError,
  type Workspace,
  macroErrorText,
} from '@cyberismo/data-handler';
import type {
  CardTransition,
  CardViewField,
  CardViewResult,
  QueryResult,
  RenderedContent,
  Warning,
} from '@cyberismo/model';

import { resolvingParts } from './part-source.js';

/**
 * Available transition that can be performed on the card
 */
export type AvailableTransition = Omit<CardTransition, 'denied'>;

/**
 * Enum value definition with display information
 */
export interface EnumOption {
  value: string;
  displayValue: string;
  description?: string;
}

/**
 * Field metadata with valid values for the AI to use
 */
export interface FieldInfo {
  key: string;
  displayName: string;
  description?: string;
  dataType: string;
  value: unknown;
  isCalculated: boolean;
  isOverridable: boolean;
  isEditable: boolean;
  calculatedValue?: unknown;
  visibility?: 'always' | 'optional';
  enumValues?: EnumOption[];
}

/**
 * Information about what operations are denied on this card
 */
export interface DeniedOperations {
  transitions: string[];
  move: boolean;
  delete: boolean;
  editFields: string[];
  editContent: boolean;
}

/**
 * Notification or warning about the card
 */
export interface CardNotification {
  category: string;
  title: string;
  message: string;
}

/**
 * Link to another card
 */
export interface CardLink {
  linkType: string;
  linkTypeDisplayName: string;
  cardKey: string;
  cardTitle: string;
  direction: 'inbound' | 'outbound';
  linkDescription?: string;
}

export interface RenderedCard {
  // Basic identification
  key: string;
  title: string;
  cardType: string;
  cardTypeDisplayName: string;

  // Workflow state
  workflowState: string;
  availableTransitions: AvailableTransition[];

  // Content
  rawContent: string;
  parsedContent: string;

  // Metadata fields with valid values
  fields: FieldInfo[];

  // Hierarchy
  children: string[];
  parent?: string;

  // Attachments
  attachments: Array<{
    card: string;
    fileName: string;
    mimeType: string | null;
  }>;

  // Labels and links
  labels: string[];
  links: CardLink[];

  // Permissions - what can/cannot be done
  deniedOperations: DeniedOperations;

  // What rendering the content left as it was: xrefs it could not resolve
  warnings?: Warning[];

  // Notifications and policy checks
  notifications: CardNotification[];
  policyChecks: {
    successes: { category: string; title: string }[];
    failures: {
      category: string;
      title: string;
      errorMessage: string;
      fieldName?: string;
    }[];
  };
}

/**
 * Render a card with full macro evaluation, HTML conversion, and extended metadata.
 * If the card query fails, e.g. on a broken calculation or on an error the
 * query language reports, the card is given without what the query adds.
 * Any other error, and an unavailable logic backend, fails the call.
 */
export async function renderCard(
  ws: Workspace,
  cardKey: string,
): Promise<RenderedCard> {
  let view: CardViewResult;
  try {
    view = await ws.cards.view(cardKey);
  } catch (error) {
    if (
      !(error instanceof LogicError) ||
      error instanceof LogicUnavailableError
    ) {
      throw error;
    }
    return renderCardDetails(ws, cardKey);
  }
  const rawContent = view.rawContent ?? '';
  const parsedContent = await toHtml(
    cardKey,
    {
      content: view.renderedContent ?? '',
      parts: view.renderedParts ?? {},
      ...(view.renderError !== undefined ? { error: view.renderError } : {}),
    },
    rawContent,
  );

  return {
    key: view.key,
    title: view.title,
    cardType: view.cardType,
    cardTypeDisplayName: view.cardTypeDisplayName || view.cardType,
    workflowState: view.workflowState,
    // The tool lists only the transitions that can be made.
    availableTransitions: view.transitions
      .filter((transition) => transition.denied === undefined)
      .map(({ name, toState, toStateCategory }) => ({
        name,
        toState,
        toStateCategory,
      })),
    rawContent,
    parsedContent,
    fields: view.fields.map(toFieldInfo),
    children: view.children,
    parent: view.parent,
    attachments: view.attachments,
    labels: view.labels,
    links: transformLinks(view.links),
    deniedOperations: transformDeniedOperations(view.deniedOperations),
    notifications: transformNotifications(view.notifications),
    policyChecks: view.policyChecks,
    ...(view.renderWarnings ? { warnings: view.renderWarnings } : {}),
  };
}

// The card from its details alone: no fields, links, transitions or denials.
// The details and the rendered content come from one snapshot.
async function renderCardDetails(
  ws: Workspace,
  cardKey: string,
): Promise<RenderedCard> {
  const { card, parsedContent, warnings } = await ws.consistent(async () => {
    const card = await ws.cards.details(cardKey);
    const rawContent = card.content ?? '';
    try {
      const rendered = await ws.render.card(cardKey);
      return {
        card,
        parsedContent: await toHtml(cardKey, rendered, rawContent),
        warnings: rendered.warnings,
      };
    } catch (error) {
      if (error instanceof LogicUnavailableError) throw error;
      return { card, parsedContent: macroErrorText(error, rawContent) };
    }
  });
  const rawContent = card.content ?? '';
  const cardType = card.metadata?.cardType ?? '';
  return {
    key: card.key,
    title: card.metadata?.title ?? '',
    cardType,
    cardTypeDisplayName: cardType,
    workflowState: card.metadata?.workflowState ?? '',
    availableTransitions: [],
    rawContent,
    parsedContent,
    fields: [],
    children: card.children ?? [],
    parent: card.parent,
    attachments: card.attachments ?? [],
    labels: card.metadata?.labels ?? [],
    links: [],
    deniedOperations: {
      transitions: [],
      move: false,
      delete: false,
      editFields: [],
      editContent: false,
    },
    notifications: [],
    policyChecks: { successes: [], failures: [] },
    ...(warnings?.length ? { warnings } : {}),
  };
}

// Rendered content as HTML. Content whose macros failed is shown as it is.
async function toHtml(
  cardKey: string,
  rendered: RenderedContent,
  rawContent: string,
): Promise<string> {
  if (rendered.error !== undefined) {
    return rendered.content;
  }
  try {
    return (
      await convert(rendered.content, {
        safe: 'secure',
        extension_registry: resolvingParts(rendered.parts),
        attributes: {
          imagesdir: `/api/cards/${cardKey}/a`,
          icons: 'font',
        },
      })
    ).toString();
  } catch (error) {
    return macroErrorText(error, rawContent);
  }
}

// A field as the tool shows it, with its valid values.
function toFieldInfo(field: CardViewField): FieldInfo {
  return {
    key: field.key,
    displayName: field.fieldDisplayName || field.key,
    description: field.fieldDescription,
    dataType: field.dataType,
    value: field.value,
    isCalculated: field.isCalculated,
    isOverridable: field.isOverridable,
    isEditable: field.isEditable,
    calculatedValue: field.calculatedValue,
    visibility: field.visibility,
    enumValues: field.enumValues?.map((ev) => ({
      value: ev.enumValue,
      displayValue: ev.enumDisplayValue || ev.enumValue,
      description: ev.enumDescription,
    })),
  };
}

/**
 * Transform calculation links to simpler CardLink format
 */
function transformLinks(links: QueryResult<'card'>['links']): CardLink[] {
  return links.map((link) => ({
    linkType: link.linkType,
    linkTypeDisplayName: link.displayName,
    cardKey: link.key,
    cardTitle: link.title,
    direction: link.direction,
    linkDescription: link.linkDescription,
  }));
}

/**
 * Transform denied operations to a simpler format
 */
function transformDeniedOperations(
  deniedOps: QueryResult<'card'>['deniedOperations'],
): DeniedOperations {
  return {
    transitions: deniedOps.transition?.map((t) => t.transitionName) || [],
    move: (deniedOps.move?.length || 0) > 0,
    delete: (deniedOps.delete?.length || 0) > 0,
    editFields: deniedOps.editField?.map((f) => f.fieldName) || [],
    editContent: (deniedOps.editContent?.length || 0) > 0,
  };
}

/**
 * Transform notifications to simpler format
 */
function transformNotifications(
  notifications: QueryResult<'card'>['notifications'],
): CardNotification[] {
  return notifications.map((n) => ({
    category: n.category,
    title: n.title,
    message: n.message,
  }));
}
