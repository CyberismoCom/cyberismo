// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  DataType,
  SearchFilter,
  WorkflowCategory,
} from '@cyberismo/model';

/**
 * Where the cards of a project directory are indexed and searched. A
 * backend only stores and searches documents; it never reads a project,
 * and it returns only ids and scores. One backend serves the whole
 * directory, so scores across projects compare.
 *
 * The shared suite in test/search-contract/contract.ts holds every backend
 * to the same answers.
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
   * @throws DHValidationError when the limit is above MAX_SEARCH_LIMIT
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

export interface SearchQuery {
  /** The user's words; may be empty when filters are given. */
  text: string;
  /** The last word also matches as a prefix, for search as you type. */
  prefix?: boolean;
  /** Always given, and only projects the caller may read. */
  projects: string[];
  /** Every filter must hold. */
  filters?: SearchFilter[];
  limit: number;
  offset: number;
}
