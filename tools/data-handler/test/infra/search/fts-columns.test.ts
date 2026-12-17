// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { fts, SCHEMA_SQL } from '@cyberismo/model/search/sqlite-sql';

// drizzle cannot declare the FTS5 table, so its columns are typed by hand
// beside FTS_SQL; the two must agree.
describe('FTS5 columns', () => {
  it('types the columns FTS_SQL creates', () => {
    const database = new DatabaseSync(':memory:');
    try {
      database.exec(SCHEMA_SQL);
      const created = database
        .prepare('PRAGMA table_info(fts)')
        .all()
        .map((column) => column.name);
      const typed = getTableConfig(fts)
        .columns.map((column) => column.name)
        .filter((name) => name !== 'rowid');
      expect(typed).toEqual(created);
    } finally {
      database.close();
    }
  });
});
