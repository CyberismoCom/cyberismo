// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The tables of the cache database, which holds the SQLite search index.
// This file is drizzle-kit's schema (drizzle.config.ts): `pnpm db:generate`
// writes their CREATE SQL into sqlite-tables.gen.ts. The FTS5 table, which
// drizzle cannot express, is FTS_SQL below, and is declared for typing in
// sqlite-sql.ts. Any change to the SQL gives a new cache file; nothing is
// migrated.
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/** The projects whose rows the cache holds, by real path. */
export const projects = sqliteTable('projects', {
  /** The project's real path: rows survive a moved working directory. */
  path: text('path').primaryKey(),
  /** What hits and filters name; two paths may share one. */
  prefix: text('prefix').notNull(),
});

/** One row per indexed card; its id is also the FTS5 rowid. */
export const docs = sqliteTable(
  'docs',
  {
    id: integer('id').primaryKey(),
    /** The project's real path: rows survive a moved working directory. */
    path: text('path')
      .notNull()
      .references(() => projects.path, { onDelete: 'cascade' }),
    /** Copied for the order rule (score, project, key). */
    prefix: text('prefix').notNull(),
    key: text('key').notNull(),
    hash: text('hash').notNull(),
    title: text('title').notNull(),
    cardType: text('card_type').notNull(),
    state: text('state').notNull(),
    category: text('category').notNull(),
  },
  (t) => [
    uniqueIndex('docs_path_key').on(t.path, t.key),
    index('docs_title').on(
      t.path,
      sql`${t.title} COLLATE NOCASE`,
      t.prefix,
      t.key,
    ),
  ],
);

export const labels = sqliteTable(
  'labels',
  {
    doc: integer('doc')
      .notNull()
      .references(() => docs.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
  },
  (t) => [
    index('labels_label').on(t.label, t.doc),
    index('labels_doc').on(t.doc),
  ],
);

/**
 * One row per field value; a list gives one per item. s and n both null is
 * an empty value; no row means the card type lacks the field.
 */
export const fieldValues = sqliteTable(
  'field_values',
  {
    doc: integer('doc')
      .notNull()
      .references(() => docs.id, { onDelete: 'cascade' }),
    /** The field type's resource name. */
    name: text('name').notNull(),
    /** The data type: a filter names both. */
    type: text('type').notNull(),
    /** Text, date, dateTime, enum key, list key, email. */
    s: text('s'),
    /** Integer, number, boolean (0 or 1). */
    n: real('n'),
  },
  (t) => [
    index('field_values_s').on(t.name, t.type, t.s, t.doc),
    index('field_values_n').on(t.name, t.type, t.n, t.doc),
    index('field_values_doc').on(t.doc),
  ],
);

/**
 * The FTS5 table. An ordinary table, not contentless: it keeps its own
 * copy of the words, so deleting a row removes them exactly and bm25()
 * stays right on every SQLite version. A docs row deleted by a cascade (a
 * pruned project) takes its words along.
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
 * The version of how a card becomes index rows (indexRows in
 * sqlite-sql.ts): its words, their stems and the rows built from them.
 * Bump it on any such change; it is part of the cache file's name, so the
 * next start builds a new index. A test holds the rows of a fixed card to
 * it.
 */
export const INDEX_VERSION = 1;
