// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { CardAttachment, Context } from './project-interfaces.js';
import type { QueryResult } from '../types/queries.js';
import type { RenderedParts } from './parts.js';
import type { Warning } from './warnings.js';

// Parameters of a report run; the card is the report's context.
export interface ReportParameters {
  /** The card the report runs for. Without it, the report has no card. */
  cardKey?: string;
  [key: string]: unknown;
}

// The version before and after a bump; no previous one on the first version.
export interface VersionBump {
  previousVersion: string | undefined;
  newVersion: string;
}

// What an action did that its caller shows: the cards it created, in
// creation order.
export interface ActionResult {
  created: { key: string; title: string }[];
}

// A published (or, in a dry run, publishable) version.
export interface PublishResult {
  version: string;
  remote: string;
  dryRun: boolean;
}

// How and for which card content is rendered. A failing macro gives
// 'Macro error: <message>' followed by 'fallback' (the content by default).
export interface RenderOptions {
  cardKey: string;
  context: Context;
  mode: 'static' | 'inject' | 'staticSite';
  fallback?: string;
}

// Rendered content, the parts its references name (by id), and the macro
// failure it stands for, if any. A failed render has no parts. A card's
// render has the warnings of its xrefs to other cards.
export interface RenderedContent {
  content: string;
  parts: RenderedParts;
  error?: string;
  warnings?: Warning[];
}

// A card's rendered content as the card API serves it: AsciiDoc in which
// each part is a reference, and the parts by id.
export interface RenderedCardContent {
  adocContent: string;
  parts: RenderedParts;
}

// A rendered PDF, with what it left out or drew differently: xrefs it could
// not resolve, mermaid diagrams it could not draw, and the warnings
// asciidoctor-pdf reported.
export interface ExportedPdf {
  pdf: Uint8Array;
  warnings: Warning[];
}

// An AsciiDoc export: file contents by path relative to the export folder.
export type AdocFiles = { [path: string]: Uint8Array };

// A workflow transition from the card's current state. A transition a
// policy denies has the reason in 'denied'.
export interface CardTransition {
  name: string;
  toState: string;
  toStateCategory?: string;
  denied?: string;
}

// A field of a viewed card, and whether it can be edited now: it is not
// calculated, or its calculated value may be overridden, and no policy
// denies editing it.
export type CardViewField = QueryResult<'card'>['fields'][number] & {
  isEditable: boolean;
};

// A card as a view shows it: what the card query gives (fields, links,
// notifications, policy checks, denied operations), the card's place in the
// tree, its attachments, the transitions from its state, and, unless left
// out, its content stored and rendered.
export interface CardViewResult extends QueryResult<'card'> {
  fields: CardViewField[];
  transitions: CardTransition[];
  parent: string;
  children: string[];
  attachments: CardAttachment[];
  // The stored AsciiDoc content.
  rawContent?: string;
  // The content as AsciiDoc, its macros evaluated and card xrefs rewritten.
  renderedContent?: string;
  // The parts the references in 'renderedContent' name, by id.
  renderedParts?: RenderedParts;
  // The message of the macro error 'renderedContent' shows, if any.
  renderError?: string;
  // The xrefs to other cards that 'renderedContent' could not resolve, if any.
  renderWarnings?: Warning[];
}
