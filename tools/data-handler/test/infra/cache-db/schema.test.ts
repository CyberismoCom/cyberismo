// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from 'drizzle-kit/api';
import { WorkflowCategory } from '@cyberismo/model';
import * as searchTables from '@cyberismo/model/search/sqlite-tables';

import * as cacheTables from '../../../src/infra/cache-db/schema.js';
import { TABLES_SQL } from '../../../src/infra/cache-db/schema.gen.js';
import { INDEX_VERSION } from '../../../src/infra/cache-db/schema.js';
import { indexRows } from '../../../src/infra/search/sqlite-backend.js';
import { doc, field } from '../../search-contract/fixtures.js';

const statements = (sql: string) =>
  sql
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement !== '');

// The rows each INDEX_VERSION makes of the card below, hashed. A change
// to them needs a new INDEX_VERSION, and its hash here.
const ROWS_BY_INDEX_VERSION: Record<number, string> = {
  1: 'c5e1618e9030254b72b58053f8a0b0e2d2b9a758710e059e31b5194468d2c1af',
};

describe('cache schema', () => {
  it('embeds the SQL drizzle-kit makes of the tables (run pnpm db:generate)', async () => {
    const empty = await generateSQLiteDrizzleJson({});
    const tables = await generateSQLiteDrizzleJson({
      ...cacheTables,
      ...searchTables,
    });
    const sql = await generateSQLiteMigration(empty, tables);
    expect(statements(TABLES_SQL).sort()).toEqual(
      statements(sql.join(';')).sort(),
    );
  });

  it('makes the same index rows of a card until INDEX_VERSION changes', () => {
    const rows = indexRows({
      ...doc('alpha', 'alpha_1', {
        title: 'Risks of the Café policies',
        content: 'Running CI/CD for docs_26, v2.0 and e-mail: Ελληνικά.',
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
      stateCategory: WorkflowCategory.active,
    });
    const hash = createHash('sha256')
      .update(JSON.stringify(rows))
      .digest('hex');
    expect(hash).toBe(ROWS_BY_INDEX_VERSION[INDEX_VERSION]);
  });
});
