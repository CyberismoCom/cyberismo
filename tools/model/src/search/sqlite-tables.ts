// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search tables of the SQLite index, other than the FTS5 table. This
// file is drizzle-kit's schema for the search tables (data-handler's
// drizzle-search.config.ts): it holds only tables drizzle-kit should create.
// The FTS5 table is declared for typing in sqlite-sql.ts and created by
// hand-written SQL.
import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// The cache database's projects table, which the cache database creates and
// migrates. Declared here only as the target of the foreign keys; not
// exported, so drizzle-kit does not create it with the search tables.
const projects = sqliteTable('projects', {
  path: text('path').primaryKey(),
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
