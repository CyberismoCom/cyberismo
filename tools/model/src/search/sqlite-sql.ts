// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The SQL of the SQLite search index: the rows a card becomes, the writes
// and the search query, built with drizzle over any sqlite-proxy database.
// It lives in model, with the tables, because the static site runs the same
// query in the browser on an exported index; data-handler only runs it on
// its connection.
import { and, count, eq, gte, lte, ne, sql } from 'drizzle-orm';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import type { DataType } from '../interfaces/resource-interfaces.js';
import type {
  SearchDocument,
  SearchField,
  SearchFilter,
  SearchHit,
  SearchQuery,
} from '../interfaces/search.js';
import { parseQuery } from './query.js';
import {
  docs,
  FTS_SQL,
  fieldValues,
  labels,
  projects,
} from './sqlite-tables.js';
import { TABLES_SQL } from './sqlite-tables.gen.js';
import { stem, stems, words } from './text.js';

export {
  docs,
  fieldValues,
  INDEX_VERSION,
  labels,
  projects,
} from './sqlite-tables.js';

/** Every table of the cache database, as SQL. */
export const SCHEMA_SQL = TABLES_SQL + FTS_SQL;

/**
 * The FTS5 table, declared as an ordinary table only so code gets typed
 * columns; drizzle cannot model a virtual table. The real one is created by
 * hand-written SQL, and the statement check test holds the two together.
 */
export const fts = sqliteTable('fts', {
  rowid: integer('rowid').notNull(),
  key: text('key').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  fields: text('fields').notNull(),
  links: text('links').notNull(),
  rendered: text('rendered').notNull(),
  raw: text('raw').notNull(),
});

// bm25() weights in column order: key, title, content, fields, links,
// rendered, raw. bm25() is lower for better matches.
const BM25 = sql.raw(`bm25(fts, ${[10, 5, 2, 2, 2, 1, 0.5].join(', ')})`);

// The data types whose values are numbers in field_values.n.
const NUMERIC: DataType[] = ['boolean', 'integer', 'number'];

/** A project to search in: its prefix and its real path. */
export interface SqlSearchProject {
  prefix: string;
  path: string;
}

// Database is the only thing read from it; any schema will do.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SearchDatabase = SqliteRemoteDatabase<any>;

const quote = (word: string) => `"${word.replaceAll('"', '""')}"`;
// The stemmed columns: every column but the key, which holds the key
// unstemmed, and raw.
const STEMMED = '{title content fields links rendered}';

/**
 * The FTS5 MATCH text. Every word must match: its stem in a stemmed
 * column, or the word itself as the whole key; the last word with prefix
 * also as a prefix of the raw words. Each word is quoted, so quotes, '-'
 * and 'OR' are plain text. null: no words.
 */
export function matchText(text: string, prefix = false): string | null {
  const query = parseQuery(text, prefix);
  if (query.words.length === 0) return null;
  return query.words
    .map((word, i) => {
      const terms = [`${STEMMED}: ${quote(stem(word))}`, `key: ${quote(word)}`];
      if (query.prefix && i === query.words.length - 1)
        terms.push(`raw: ${quote(word)}*`);
      return `(${terms.join(' OR ')})`;
    })
    .join(' AND ');
}

/**
 * `column IN (SELECT value FROM json_each(?))`: a list as one parameter,
 * so the SQL text never depends on the list's length.
 */
export const inJson = (column: SQLWrapper, values: unknown[]) =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

// The (prefix, path) pairs of the projects, as one parameter.
const inProjects = (projects: SqlSearchProject[]) =>
  sql`(${docs.prefix}, ${docs.path}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${JSON.stringify(
    projects.map(({ prefix, path }) => [prefix, path]),
  )}))`;

// A filter's values as stored: booleans as 1 and 0 in n, the rest as
// text in s.
const storedValues = (values: (string | boolean)[]) =>
  values.map((value) => (typeof value === 'boolean' ? +value : value));

function condition(db: SearchDatabase, filter: SearchFilter): SQL {
  if (filter.on === 'state') {
    const names = filter.anyOf.flatMap((item) =>
      'name' in item ? [item.name] : [],
    );
    const categories = filter.anyOf.flatMap((item) =>
      'category' in item ? [item.category] : [],
    );
    return sql`(${inJson(docs.state, names)} OR ${inJson(docs.category, categories)})`;
  }
  if (filter.on !== 'field')
    return filter.on === 'cardType'
      ? inJson(docs.cardType, filter.anyOf)
      : sql`${docs.id} IN ${db
          .select({ doc: labels.doc })
          .from(labels)
          .where(inJson(labels.label, filter.anyOf))}`;
  const numeric = NUMERIC.includes(filter.dataType);
  const column = numeric ? fieldValues.n : fieldValues.s;
  const docsWhere = (...more: SQL[]) =>
    db
      .select({ doc: fieldValues.doc })
      .from(fieldValues)
      .where(
        and(
          eq(fieldValues.name, filter.name),
          eq(fieldValues.type, filter.dataType),
          ...more,
        ),
      );
  if ('anyOf' in filter)
    return sql`${docs.id} IN ${docsWhere(
      inJson(column, storedValues(filter.anyOf)),
    )}`;
  if ('between' in filter) {
    const [lo, hi] = filter.between;
    const bounds = [sql`${column} IS NOT NULL`];
    if (lo !== null) bounds.push(gte(column, lo));
    if (hi !== null) bounds.push(lte(column, hi));
    return sql`${docs.id} IN ${docsWhere(...bounds)}`;
  }
  // A card whose type has the field has a row for it, even when empty.
  const filled = sql`count(${fieldValues.s}) + count(${fieldValues.n})`;
  return sql`${docs.id} IN ${docsWhere()
    .groupBy(fieldValues.doc)
    .having(filter.isEmpty ? sql`${filled} = 0` : sql`${filled} > 0`)}`;
}

/** A search over the SQLite index: its projects as (prefix, path) pairs. */
export type SqlSearchQuery = Omit<SearchQuery, 'projects'> & {
  projects: SqlSearchProject[];
};

/**
 * The matching cards and their total, both in `query.projects`. Key
 * matches come first, then by score, project and key; with no words, by
 * title (ignoring case), project and key. Run it in one read transaction,
 * so the page and the total agree.
 */
export async function search(
  db: SearchDatabase,
  query: SqlSearchQuery,
): Promise<{ hits: SearchHit[]; total: number }> {
  const match = matchText(query.text, query.prefix);
  const filters = query.filters ?? [];
  if ((match === null && filters.length === 0) || query.projects.length === 0)
    return { hits: [], total: 0 };
  const where = and(
    inProjects(query.projects),
    ...filters.map((filter) => condition(db, filter)),
  );
  if (match === null) {
    const hits = await db
      .select({ project: docs.prefix, key: docs.key, score: sql<number>`0` })
      .from(docs)
      .where(where)
      .orderBy(sql`${docs.title} COLLATE NOCASE`, docs.prefix, docs.key)
      .limit(query.limit)
      .offset(query.offset);
    const [row] = await db.select({ total: count() }).from(docs).where(where);
    return { hits, total: row?.total ?? 0 };
  }
  // Aliases differ from the docs columns: drizzle names a subquery's
  // fields without the subquery's alias outside it.
  const t = db
    .select({
      ftsId: sql<number>`${fts.rowid}`.as('fts_id'),
      rank: sql<number>`${BM25}`.as('fts_rank'),
    })
    .from(fts)
    .where(sql`${fts} MATCH ${match}`)
    .as('t');
  const hits = await db
    .select({
      project: docs.prefix,
      key: docs.key,
      score: sql<number>`-${t.rank}`,
    })
    .from(t)
    .innerJoin(docs, eq(docs.id, t.ftsId))
    .where(where)
    .orderBy(
      sql`${inJson(sql`lower(${docs.key})`, parseQuery(query.text).words)} DESC`,
      sql`${t.rank}`,
      docs.prefix,
      docs.key,
    )
    .limit(query.limit)
    .offset(query.offset);
  const [row] = await db
    .select({ total: count() })
    .from(t)
    .innerJoin(docs, eq(docs.id, t.ftsId))
    .where(where);
  return { hits, total: row?.total ?? 0 };
}

// The rows of one field, as [name, type, s, n]: one per value, a list
// giving one per item.
function fieldRows(field: SearchField) {
  const values = Array.isArray(field.value)
    ? field.value.length > 0
      ? field.value
      : [null]
    : [field.value === '' ? null : field.value];
  return values.map((value) => [
    field.name,
    field.dataType,
    typeof value === 'string' ? value : null,
    typeof value === 'number' || typeof value === 'boolean' ? +value : null,
  ]);
}

// The FTS5 row: the key lower-case, each other part as its stems, and the
// raw words of every part but the key, which the last word's prefix reads.
function ftsRow(document: SearchDocument) {
  const parts = {
    title: document.title,
    content: document.content,
    fields: document.fields.map((field) => field.text).join(' '),
    links: document.links,
    rendered: document.rendered,
  };
  const stemmed = (text: string) => stems(text).join(' ');
  return {
    key: document.key.toLowerCase(),
    title: stemmed(parts.title),
    content: stemmed(parts.content),
    fields: stemmed(parts.fields),
    links: stemmed(parts.links),
    rendered: stemmed(parts.rendered),
    raw: words(Object.values(parts).join(' ')).join(' '),
  };
}

/**
 * The rows a document becomes, apart from its docs row: its words, labels
 * and field values. A change to what this gives needs a new INDEX_VERSION.
 */
export const indexRows = (document: SearchDocument) => ({
  words: ftsRow(document),
  labels: document.labels,
  fields: document.fields.flatMap(fieldRows),
});

/** A document ready to write: made outside the write transaction. */
export type IndexedDocument = ReturnType<typeof indexDocument>;

/**
 * Builds everything `document` writes. Words take time, so build them
 * before the write lock is taken: other processes wait for it.
 */
export function indexDocument(document: SearchDocument, path: string) {
  const { words, labels, fields } = indexRows(document);
  return {
    doc: {
      path,
      prefix: document.project,
      key: document.key,
      hash: document.hash,
      title: document.title,
      cardType: document.cardType,
      state: document.workflowState,
      category: document.stateCategory,
    },
    words,
    // Lists go in as one JSON parameter, however long they are.
    labels: JSON.stringify(labels),
    fields: JSON.stringify(fields),
  };
}

/** Adds or replaces documents; run in one write transaction. */
export async function writeDocuments(
  db: SearchDatabase,
  documents: IndexedDocument[],
) {
  for (const { doc } of documents)
    await db
      .insert(projects)
      .values({ path: doc.path, prefix: doc.prefix })
      .onConflictDoUpdate({
        target: projects.path,
        set: { prefix: doc.prefix },
      });
  for (const row of documents) {
    const [{ id }] = await db
      .insert(docs)
      .values(row.doc)
      .onConflictDoUpdate({ target: [docs.path, docs.key], set: row.doc })
      .returning({ id: docs.id });
    await db.delete(fts).where(eq(fts.rowid, id));
    await db.delete(labels).where(eq(labels.doc, id));
    await db.delete(fieldValues).where(eq(fieldValues.doc, id));
    await db.insert(fts).values({ rowid: id, ...row.words });
    await db.run(
      sql`INSERT INTO ${labels} (doc, label) SELECT ${id}, value FROM json_each(${row.labels})`,
    );
    await db.run(
      sql`INSERT INTO ${fieldValues} (doc, name, type, s, n) SELECT ${id}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(${row.fields})`,
    );
  }
}

// Deleting a docs row deletes its FTS5 row (a trigger), its labels and its
// field values (foreign keys).

/** Deletes the documents `keys` of one project. */
export async function deleteDocuments(
  db: SearchDatabase,
  project: SqlSearchProject,
  keys: string[],
) {
  await db
    .delete(docs)
    .where(
      and(
        eq(docs.prefix, project.prefix),
        eq(docs.path, project.path),
        inJson(docs.key, keys),
      ),
    );
}

/** Deletes every document of the prefix at any of `paths`. */
export async function deletePrefix(
  db: SearchDatabase,
  prefix: string,
  paths: string[],
) {
  await db
    .delete(docs)
    .where(and(eq(docs.prefix, prefix), inJson(docs.path, paths)));
}

/**
 * Keeps only the kept projects: a kept project's path drops the rows of
 * its earlier prefixes, and each path in `gone` left the directory, with
 * all its rows.
 */
export async function keepProjects(
  db: SearchDatabase,
  kept: SqlSearchProject[],
  gone: string[],
) {
  for (const { prefix, path } of kept)
    await db
      .delete(docs)
      .where(and(eq(docs.path, path), ne(docs.prefix, prefix)));
  await db.delete(projects).where(inJson(projects.path, gone));
}

/** The hash of each document of one project, by key. */
export async function documentHashes(
  db: SearchDatabase,
  project: SqlSearchProject,
) {
  const rows = await db
    .select({ key: docs.key, hash: docs.hash })
    .from(docs)
    .where(and(eq(docs.prefix, project.prefix), eq(docs.path, project.path)));
  return new Map(rows.map((row) => [row.key, row.hash]));
}
