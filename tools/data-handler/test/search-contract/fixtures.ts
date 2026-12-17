// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  SearchDocument,
  SearchField,
  SearchQuery,
} from '../../src/infra/search/search-backend.js';
import type { WorkflowCategory } from '@cyberismo/model';

/** The projects the suite's documents belong to. */
export const PROJECTS = ['alpha', 'beta'] as const;

/** A document with plain defaults; `hash` follows the content. */
export function doc(
  project: string,
  key: string,
  parts: Partial<Omit<SearchDocument, 'project' | 'key' | 'hash'>> = {},
): SearchDocument {
  const document = {
    project,
    key,
    title: '',
    content: '',
    cardType: `${project}/cardTypes/page`,
    workflowState: 'Draft',
    stateCategory: 'initial' as WorkflowCategory,
    labels: [],
    fields: [],
    links: '',
    rendered: '',
    ...parts,
  };
  return { ...document, hash: JSON.stringify(document) };
}

export const field = (
  name: string,
  dataType: SearchField['dataType'],
  value: SearchField['value'],
  text = value === null ? '' : String(value),
): SearchField => ({ name, dataType, value, text });

/** A query over every project of the suite. */
export const query = (
  text: string,
  options: Partial<SearchQuery> = {},
): SearchQuery => ({
  text,
  projects: [...PROJECTS],
  limit: 100,
  offset: 0,
  ...options,
});
