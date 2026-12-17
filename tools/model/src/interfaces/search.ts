// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { DataType, WorkflowCategory } from './resource-interfaces.js';

/**
 * One condition of a search; every filter of a query must hold.
 * A field filter names the field and its data type together: a card whose
 * field has another data type does not match it.
 */
export type SearchFilter =
  | { on: 'cardType' | 'labels'; anyOf: string[] }
  /** Holds when the card's state name, or its state category, is listed. */
  | {
      on: 'state';
      anyOf: ({ name: string } | { category: WorkflowCategory })[];
    }
  | {
      on: 'field';
      name: string;
      dataType: DataType;
      anyOf: (string | boolean)[];
    }
  | {
      on: 'field';
      name: string;
      dataType: DataType;
      /** Both ends included; null leaves that end open. */
      between: [string | number | null, string | number | null];
    }
  | { on: 'field'; name: string; dataType: DataType; isEmpty: boolean };

/** A part of a card that the words matched. */
export type SearchMatch =
  'key' | 'title' | 'content' | 'links' | 'rendered' | { field: string };

/** Highlights are [start, end) in UTF-16 units. */
export type Highlights = [number, number][];

/** One card found by a search. */
export interface CardSearchHit {
  /** The project's prefix. */
  project: string;
  key: string;
  /** Higher is better; only the order matters. */
  score: number;
  title: string;
  titleHighlights: Highlights;
  cardType: string;
  /** The card type's display name in the card's own project. */
  cardTypeLabel: string;
  workflowState: string;
  stateCategory: WorkflowCategory;
  /** Every part the words matched; empty for a search without words. */
  matched: SearchMatch[];
  /** The excerpt from the part the snippet rule picks, with that part's label. */
  snippet?: {
    from: SearchMatch;
    label: string;
    text: string;
    highlights: Highlights;
  };
}

/** A page of search hits. */
export interface CardSearchResult {
  hits: CardSearchHit[];
  total: number;
  /** A background pass (rendered text, calculated values) is pending or running for a project in scope. */
  stale: boolean;
}

/** One entry of a filter menu. */
export interface Option {
  /** What a filter sends: a resource name, state name, label, enum or list key, or email. */
  value: string;
  /** The display name most projects in scope use. */
  label: string;
}

/** A field a search can filter on. */
export interface FieldOption extends Option {
  dataType: DataType;
  /** Enum and list keys with display names; for a person field, the persons found on the cards in scope. */
  values?: Option[];
}

/** What the filter menus offer for the projects in scope. */
export interface SearchFilterOptions {
  cardTypes: Option[];
  /** Grouped by category; a name may sit in more than one category. */
  states: { category: WorkflowCategory; options: Option[] }[];
  labels: Option[];
  /** Only when exactly one card type is asked for. */
  fields?: FieldOption[];
}

/** The body of POST /api/search. */
export interface SearchRequest {
  text: string;
  projects?: string[];
  filters?: SearchFilter[];
  prefix?: boolean;
  limit?: number;
  offset?: number;
}

/** The body of POST /api/search/filters. */
export interface SearchFiltersRequest {
  projects?: string[];
  cardTypes?: string[];
}
