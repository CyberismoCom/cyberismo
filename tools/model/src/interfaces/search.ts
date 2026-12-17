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

/**
 * Where the cards of a project directory are indexed and searched. A
 * backend only stores and searches documents; it never reads a project,
 * and it returns only ids and scores. One backend serves the whole
 * directory, so scores across projects compare.
 *
 * Search input is validated and made canonical in front of the port
 * (searchRequestSchema in @cyberismo/model/search/request); backends trust
 * it and check nothing. The shared contract suite in data-handler holds
 * every backend to the same answers.
 */
export interface SearchBackend {
  /** Adds or replaces documents; they are searchable once this resolves. */
  upsert(documents: SearchDocument[]): Promise<void>;
  /** The documents cannot be found once this resolves. */
  remove(ids: SearchDocumentId[]): Promise<void>;
  /** Drops every document of one project, among the projects this directory owns (other folders may share the OSS file). */
  removeProject(project: string): Promise<void>;
  /** Drops every project not in `projects`, among the projects this directory owns; run at start. */
  reconcile(projects: string[]): Promise<void>;
  /** The hash of each document held in `project`, among the projects this directory owns; empty when the index was lost. */
  knownHashes(project: string): Promise<Map<string, string>>;
  /**
   * Matching cards and their scores. Key matches first, then by score,
   * project and key; with empty text, by title, project and key.
   */
  search(query: SearchQuery): Promise<{ hits: SearchHit[]; total: number }>;
}

/** The most hits one search returns. */
export const MAX_SEARCH_LIMIT = 100;

export interface SearchDocumentId {
  /** The project's prefix. */
  project: string;
  /** The card key. */
  key: string;
}

export interface SearchHit extends SearchDocumentId {
  /** Higher is better; only the order matters. */
  score: number;
}

/** One project card, as the index holds it. */
export interface SearchDocument extends SearchDocumentId {
  /** Hash of everything below; an unchanged hash skips the upsert. */
  hash: string;
  title: string;
  /** The card's own text as plain text. */
  content: string;
  /** Resource name, e.g. 'ismsa/cardTypes/risk'. */
  cardType: string;
  workflowState: string;
  /** A state without a category maps to 'none'. */
  stateCategory: WorkflowCategory;
  labels: string[];
  /** Custom fields the card type shows; calculated ones with the value the user sees. Hidden fields are left out. */
  fields: SearchField[];
  /** Outgoing links as text: per link its type's display name, the target key and the description. */
  links: string;
  /** Text the card's macros put on the page; empty until rendered or without macros. */
  rendered: string;
}

export interface SearchField {
  /** Resource name, e.g. 'base/fieldTypes/owner'. */
  name: string;
  dataType: DataType;
  /** Normalised by the indexer; null when empty. */
  value: string | number | boolean | string[] | null;
  /** The value as displayed, for text search. */
  text: string;
}

/**
 * A search as a backend gets it: it has passed searchRequestSchema, so
 * the limit and offset are whole numbers in range, a boolean field's anyOf
 * holds booleans only, a numeric range's ends are numbers, and no range
 * is over a dateTime field.
 */
export interface SearchQuery {
  /** The user's words; may be empty when filters are given. */
  text: string;
  /** The last word also matches as a prefix, for search as you type. */
  prefix?: boolean;
  /** Always given, and only projects the caller may read. */
  projects: string[];
  /** Every filter must hold. */
  filters?: SearchFilter[];
  /** 0 to MAX_SEARCH_LIMIT. */
  limit: number;
  /** 0 or more. */
  offset: number;
}
