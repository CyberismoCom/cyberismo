// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WorkflowCategory } from '@cyberismo/model';
import {
  INDEX_VERSION,
  indexDocument,
} from '@cyberismo/model/search/sqlite-sql';

import { doc, field } from '../../search-contract/fixtures.js';

// What each INDEX_VERSION writes for the card below, as a SHA-256 hash. A
// change to it needs a new INDEX_VERSION, and its hash here.
const WRITTEN_BY_INDEX_VERSION: Record<number, string> = {
  1: 'b0c8fdfe89a8942be5cb9ce4a649cd9c4064e3f5f300f586ea018d588611194e',
  // 2: the indexer leaves macro source out of the content.
  2: 'b0c8fdfe89a8942be5cb9ce4a649cd9c4064e3f5f300f586ea018d588611194e',
  // 3: raw blocks and escaped tags kept in the content, and date-times
  // without a zone read as UTC.
  3: 'b0c8fdfe89a8942be5cb9ce4a649cd9c4064e3f5f300f586ea018d588611194e',
  // 4: rendered text, calculated field values and calculated links from
  // the stored renders.
  4: 'b0c8fdfe89a8942be5cb9ce4a649cd9c4064e3f5f300f586ea018d588611194e',
};

describe('INDEX_VERSION', () => {
  it('changes when what a card writes changes', () => {
    const written = indexDocument(
      doc('alpha', 'alpha_1', {
        title: 'Risks of the Café policies',
        content: 'Running CI/CD for docs_26, v2.0 and e-mail: Ελληνικά.',
        stateCategory: WorkflowCategory.active,
        labels: ['security', 'Q3'],
        links: 'blocks alpha_2 Review',
        rendered: 'Rendered macro text',
        fields: [
          field('alpha/fieldTypes/owner', 'person', 'a@b.c', 'A B'),
          field('alpha/fieldTypes/done', 'boolean', true, 'Yes'),
          field('alpha/fieldTypes/cost', 'number', 0.5, '0.5'),
          field('alpha/fieldTypes/tags', 'list', ['x', 'y'], 'X, Y'),
          field('alpha/fieldTypes/note', 'shortText', '', ''),
        ],
      }),
    );
    const hash = createHash('sha256')
      .update(JSON.stringify(written))
      .digest('hex');
    expect(hash).toBe(WRITTEN_BY_INDEX_VERSION[INDEX_VERSION]);
  });
});
