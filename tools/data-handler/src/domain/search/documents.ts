// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A project card as the search index holds it.
import { createHash } from 'node:crypto';
import {
  WorkflowCategory,
  type Card,
  type CardType,
  type CustomField,
  type DataType,
  type FieldType,
  type MetadataContent,
  type SearchDocument,
  type SearchField,
} from '@cyberismo/model';
import type { HitPart } from '@cyberismo/model/search/match';

import { asciidocToText } from '../../infra/render/asciidoc-text.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { isEmptyFieldValue } from '../../shared/utils/constants.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { withoutMermaidBlocks } from '../../shared/utils/mermaid-renderer.js';
import { resourceOf } from '../../shared/utils/resource-utils.js';
import { coerce } from '../actions/index.js';
import { rewriteAsciidocCardXrefs } from '../macros/index.js';

const logger = getChildLogger({ module: 'search' });

/** A card's search document, with what a hit shows besides it. */
export interface CardDocument {
  document: SearchDocument;
  /** Each field's display name on the card's own card type, by field name. */
  fieldLabels: Map<string, string>;
  /** The card type's display name in the card's own project. */
  cardTypeLabel: string;
}

/** A field the card type shows, with its field type and display name. */
export interface VisibleField {
  field: CustomField;
  fieldType: FieldType;
  label: string;
}

/**
 * The fields `cardType` shows, always or optionally, in its order; hidden
 * fields and fields whose type the project lacks are left out.
 */
export function visibleFields(
  checkout: Checkout,
  cardType: CardType,
): VisibleField[] {
  const visible = new Set([
    ...cardType.alwaysVisibleFields,
    ...cardType.optionallyVisibleFields,
  ]);
  return cardType.customFields.flatMap((field) => {
    const fieldType = visible.has(field.name)
      ? resourceOf(checkout, field.name, 'fieldTypes')
      : undefined;
    return fieldType
      ? [
          {
            field,
            fieldType,
            label: field.displayName || fieldType.displayName || field.name,
          },
        ]
      : [];
  });
}

// Handlebars macro blocks, {{#name ...}}...{{/name}}; a tag escaped with
// a backslash is text.
const MACRO_BLOCK = /(?<!\\)\{\{#([\w-]+)[^{}]*\}\}[\s\S]*?\{\{\/\1\}\}/g;
// A raw block, whose content is text, macro examples and all.
const RAW_BLOCK = /(?<!\\)\{\{#raw\}\}([\s\S]*?)\{\{\/raw\}\}/g;
// A tag escaped with a backslash: Handlebars shows it without the backslash.
const ESCAPED_TAG = /\\(\{\{[^{}]*\}\})/g;
// Text set aside while the rest is converted: private-use characters, which
// AsciiDoc leaves as they are.
const KEPT = /\uE000(\d+)\uE001/g;

// The card's own text as plain text: links to cards as their label or
// title, mermaid diagrams left out. Macros are not run, and give no text:
// what they put on the page is the rendered text, not the content. Raw
// blocks and escaped tags stay as text.
async function contentText(
  checkout: Checkout,
  asciidoc: string,
): Promise<string> {
  const kept: string[] = [];
  const keep = (text: string) => `\uE000${kept.push(text) - 1}\uE001`;
  const restore = (text: string) =>
    text.replace(KEPT, (_, i: string) => kept[Number(i)]);
  const withoutMacros = restore(
    asciidoc
      .replace(RAW_BLOCK, (_, raw: string) => keep(raw))
      .replace(MACRO_BLOCK, ''),
  ).replace(ESCAPED_TAG, (_, tag: string) => keep(tag));
  // Known limitation: an xref without a label becomes its target's title.
  // Renaming or removing the target does not re-index the cards that link
  // to it, so their content keeps the old title (and their search results
  // are not marked stale) until the next full catch-up, at the next start.
  return restore(
    await asciidocToText(
      withoutMermaidBlocks(
        rewriteAsciidocCardXrefs(withoutMacros, checkout, 'text', () => {}),
      ),
    ),
  );
}

// A date-time without a zone, as the app's date-time input gives it.
const LOCAL_DATE_TIME = /T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?$/;

// A field's value as the index stores it, by the code the write path uses
// to turn text into a value: dates as YYYY-MM-DD, date-times as UTC
// instants, persons' emails lower-case. Empty values, and a list with no
// items, are null; undefined when the value does not convert.
function normaliseValue(
  value: MetadataContent | undefined,
  dataType: DataType,
): SearchField['value'] | undefined {
  if (isEmptyFieldValue(value)) return null;
  if (dataType === 'list') {
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
      return undefined;
    return value.length > 0 ? (value as string[]) : null;
  }
  if (typeof value === 'object') return undefined;
  let text = String(value);
  // The app saves a date-time without a zone; it is read as UTC.
  if (dataType === 'dateTime' && LOCAL_DATE_TIME.test(text)) text += 'Z';
  const coerced = coerce(dataType, text);
  return typeof coerced === 'string' && dataType === 'person'
    ? coerced.toLowerCase()
    : coerced;
}

// The value as the card shows it, for text search.
function displayText(
  value: SearchField['value'],
  fieldType: FieldType,
): string {
  if (value === null) return '';
  const shown = (key: string) =>
    fieldType.enumValues?.find((item) => item.enumValue === key)
      ?.enumDisplayValue || key;
  if (Array.isArray(value)) return value.map(shown).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (fieldType.dataType === 'enum') return shown(String(value));
  return String(value);
}

// The fields the card type shows, in its order: a calculated field with
// the user's override, when it may have one. Calculated values come from
// the logic program and are not part of the document yet.
export function fieldsOf(
  card: Pick<Card, 'key' | 'metadata'>,
  shown: VisibleField[],
): SearchField[] {
  return shown.map(({ field, fieldType }) => {
    const stored =
      field.isCalculated && !field.enableOverride
        ? undefined
        : card.metadata?.[field.name];
    let value = normaliseValue(stored, fieldType.dataType);
    if (value === undefined) {
      logger.warn(
        `Card '${card.key}': the value of '${field.name}' is no ${fieldType.dataType}; searched as empty`,
      );
      value = null;
    }
    return {
      name: field.name,
      dataType: fieldType.dataType,
      value,
      text: displayText(value, fieldType).normalize('NFC'),
    };
  });
}

// Each outgoing link as a line: its type's display name, the target key
// and the description.
function linksOf(checkout: Checkout, card: Card): string {
  return (card.metadata?.links ?? [])
    .map((link) =>
      [
        resourceOf(checkout, link.linkType, 'linkTypes')?.outboundDisplayName ??
          link.linkType,
        link.cardKey,
        link.linkDescription ?? '',
      ]
        .join(' ')
        .trim(),
    )
    .join('\n')
    .normalize('NFC');
}

/**
 * A project card's search document. Hidden fields are left out; the text
 * the card's macros put on the page comes later, and is empty here.
 */
export async function cardDocument(
  checkout: Checkout,
  card: Card,
): Promise<CardDocument> {
  const metadata = card.metadata;
  const cardTypeName = metadata?.cardType ?? '';
  const cardType = resourceOf(checkout, cardTypeName, 'cardTypes');
  const workflow = cardType
    ? resourceOf(checkout, cardType.workflow, 'workflows')
    : undefined;
  const workflowState = metadata?.workflowState ?? '';
  const shown = cardType ? visibleFields(checkout, cardType) : [];
  const parts = {
    project: checkout.projectPrefix,
    key: card.key,
    title: (metadata?.title ?? '').normalize('NFC'),
    content: (await contentText(checkout, card.content ?? '')).normalize('NFC'),
    cardType: cardTypeName,
    workflowState,
    stateCategory:
      workflow?.states.find((state) => state.name === workflowState)
        ?.category ?? WorkflowCategory.none,
    labels: metadata?.labels ?? [],
    fields: fieldsOf(card, shown),
    links: linksOf(checkout, card),
    rendered: '',
  };
  const hash = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return {
    document: { ...parts, hash },
    fieldLabels: new Map(shown.map(({ field, label }) => [field.name, label])),
    cardTypeLabel: cardType?.displayName || cardTypeName,
  };
}

/**
 * A card's parts in the snippet rule's order: the fields shown (in the
 * card type's order), content, link text, rendered text.
 */
export function hitParts({ document, fieldLabels }: CardDocument): HitPart[] {
  return [
    ...document.fields
      .filter((field) => field.text)
      .map((field) => ({
        from: { field: field.name },
        label: fieldLabels.get(field.name) ?? field.name,
        text: field.text,
      })),
    { from: 'content', label: 'Content', text: document.content },
    { from: 'links', label: 'Links', text: document.links },
    { from: 'rendered', label: 'On the page', text: document.rendered },
  ];
}
