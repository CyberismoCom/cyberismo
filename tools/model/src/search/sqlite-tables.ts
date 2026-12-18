// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The tables of the cache database, which holds the SQLite search index
// and the cards' stored renders.
// This file is drizzle-kit's schema (drizzle.config.ts): `pnpm db:generate`
// writes their CREATE SQL into sqlite-tables.gen.ts. The FTS5 table, which
// drizzle cannot express, is FTS_SQL below, and is declared for typing in
// sqlite-sql.ts. Any change to the SQL gives a new cache file; nothing is
// migrated.
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/** One row per indexed card; its id is also the FTS5 rowid. */
export const docs = sqliteTable(
  'docs',
  {
    id: integer('id').primaryKey(),
    /** The project's prefix: unique in a project directory. */
    prefix: text('prefix').notNull(),
    key: text('key').notNull(),
    hash: text('hash').notNull(),
    title: text('title').notNull(),
    cardType: text('card_type').notNull(),
    state: text('state').notNull(),
    category: text('category').notNull(),
  },
  (t) => [uniqueIndex('docs_prefix_key').on(t.prefix, t.key)],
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
 * What the background pass made of each card: the text its macros put on
 * the page, and its calculated field values and links. A cache: losing a
 * row only costs rendering the card again.
 */
export const renders = sqliteTable(
  'renders',
  {
    prefix: text('prefix').notNull(),
    key: text('key').notNull(),
    rendered: text('rendered').notNull(),
    /** The calculated field values and links, as JSON. */
    calculated: text('calculated').notNull(),
    /** The hash of the project's files when the render started. */
    projectHash: text('project_hash').notNull(),
    /** The version of the renderer that made it. */
    renderer: integer('renderer').notNull(),
    /** When it was made, in milliseconds since the epoch. */
    renderedAt: integer('rendered_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.prefix, t.key] })],
);

/**
 * The FTS5 table. An ordinary table, not contentless: it keeps its own
 * copy of the words, so deleting a row removes them exactly and bm25()
 * stays right on every SQLite version. Deleting a docs row deletes its
 * words (the trigger), labels and field values (foreign keys).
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
 * The version of how a card becomes index rows (indexDocument in
 * sqlite-sql.ts): its words, their stems and the rows built from them.
 * Bump it on any such change; it is part of the cache file's name, so the
 * next start builds a new index. A test holds the rows of a fixed card to
 * it.
 */
export const INDEX_VERSION = 4;
