// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { words } from '@cyberismo/model/search/text';

import { SEARCH_TABLES } from '../../../src/infra/search/search-tables.gen.js';

// The words model's tokenizer makes must be the terms SQLite's FTS5 table
// makes of the same text, or a stored word and a query word could differ.
describe('tokenizer parity', () => {
  it('gives the terms the FTS5 table gives, for mixed text', () => {
    const text = [
      'Plain words, Capitals and punctuation: end.',
      'docs_26 snake_case_name CI/CD e-mail user@example.com',
      'Numbers 3.14 1,000 42nd v2.0',
      'Café naïve Ünïcödé ÅSTRÖM straße',
      'Ελληνικά кириллица 東京タワー',
      'quotes "here" (parens) [brackets] {braces} #hash',
    ].join('\n');
    const database = new DatabaseSync(':memory:');
    try {
      for (const { sql } of SEARCH_TABLES)
        for (const statement of sql) database.exec(statement);
      database.prepare('INSERT INTO fts (content) VALUES (?)').run(text);
      database.exec("CREATE VIRTUAL TABLE terms USING fts5vocab(fts, 'row')");
      const terms = database
        .prepare('SELECT term FROM terms ORDER BY term')
        .all()
        .map((row) => row.term);
      expect([...new Set(words(text))].sort()).toEqual(terms);
    } finally {
      database.close();
    }
  });
});
