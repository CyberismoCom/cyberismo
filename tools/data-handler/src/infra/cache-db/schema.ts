// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The cache database's own tables. drizzle-kit reads this file and the
// search tables in @cyberismo/model/search/sqlite-tables (drizzle.config.ts)
// to write their SQL into schema.gen.ts: run `pnpm db:generate` after a
// change. Any change to the SQL gives a new cache file; nothing is migrated.
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The projects whose rows the cache holds, by real path. */
export const projects = sqliteTable('projects', {
  /** The project's real path: rows survive a moved working directory. */
  path: text('path').primaryKey(),
  /** What hits and filters name; two paths may share one. */
  prefix: text('prefix').notNull(),
});

/**
 * The FTS5 table, which drizzle cannot express. An ordinary table, not
 * contentless: it keeps its own copy of the words, so deleting a row
 * removes them exactly and bm25() stays right on every SQLite version. A
 * docs row deleted by a cascade (a pruned project) takes its words along.
 */
export const FTS_SQL = `
CREATE VIRTUAL TABLE fts USING fts5(
  key, title, content, fields, links, rendered, raw,
  detail = full, prefix = '2 3',
  tokenize = "unicode61 remove_diacritics 0 tokenchars '_'"
);
CREATE TRIGGER docs_fts_delete AFTER DELETE ON docs BEGIN
  DELETE FROM fts WHERE rowid = old.id;
END;
`;

/**
 * The version of how a card becomes index rows: its words, their stems
 * and the document built from it. Bump it on any such change; it is part
 * of the cache file's name, so the next start builds a new index.
 */
export const INDEX_VERSION = 1;
