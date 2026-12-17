// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from 'drizzle-kit/api';

import { WorkflowCategory } from '../../src/interfaces/resource-interfaces.js';
import type { SearchField } from '../../src/interfaces/search.js';
import { indexRows, INDEX_VERSION } from '../../src/search/sqlite-sql.js';
import * as tables from '../../src/search/sqlite-tables.js';
import { TABLES_SQL } from '../../src/search/sqlite-tables.gen.js';

const statements = (sql: string) =>
  sql
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement !== '');

// The rows each INDEX_VERSION makes of the card below, hashed. A change
// to them needs a new INDEX_VERSION, and its hash here.
const ROWS_BY_INDEX_VERSION: Record<number, string> = {
  1: '61a850ef',
};

// A 32-bit FNV-1a hash: enough to see that the rows changed.
function fnv1a(text: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

const field = (
  name: string,
  dataType: SearchField['dataType'],
  value: SearchField['value'],
  text: string,
): SearchField => ({ name, dataType, value, text });

describe('SQLite tables', () => {
  it('embeds the SQL drizzle-kit makes of the tables (run pnpm db:generate)', async () => {
    const empty = await generateSQLiteDrizzleJson({});
    const current = await generateSQLiteDrizzleJson({ ...tables });
    const sql = await generateSQLiteMigration(empty, current);
    expect(statements(TABLES_SQL).sort()).toEqual(
      statements(sql.join(';')).sort(),
    );
  });

  it('makes the same index rows of a card until INDEX_VERSION changes', () => {
    const rows = indexRows({
      project: 'alpha',
      key: 'alpha_1',
      hash: '',
      title: 'Risks of the Café policies',
      content: 'Running CI/CD for docs_26, v2.0 and e-mail: Ελληνικά.',
      cardType: 'alpha/cardTypes/page',
      workflowState: 'Draft',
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
    });
    const hash = fnv1a(JSON.stringify(rows));
    expect(hash).toBe(ROWS_BY_INDEX_VERSION[INDEX_VERSION]);
  });
});
