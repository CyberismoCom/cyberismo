// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from 'drizzle-kit/api';

import * as tables from '../../src/search/sqlite-tables.js';
import { TABLES_SQL } from '../../src/search/sqlite-tables.gen.js';

const statements = (sql: string) =>
  sql
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement !== '');

describe('SQLite tables', () => {
  it('embeds the SQL drizzle-kit makes of the tables (run pnpm db:generate)', async () => {
    const empty = await generateSQLiteDrizzleJson({});
    const current = await generateSQLiteDrizzleJson({ ...tables });
    const sql = await generateSQLiteMigration(empty, current);
    expect(statements(TABLES_SQL).sort()).toEqual(
      statements(sql.join(';')).sort(),
    );
  });
});
