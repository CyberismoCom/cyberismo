// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The SQL of the SQLite search index: the rows a card becomes, the writes
// and the search query, built with drizzle over any sqlite-proxy database.
// It lives in model, with the tables, because the static site runs the same
// query in the browser on an exported index; data-handler only runs it on
// its connection.
import { and, count, eq, gte, lte, sql } from 'drizzle-orm';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import type { DataType } from '../interfaces/resource-interfaces.js';
import type {
  SearchDocument,
  SearchDocumentId,
  SearchField,
  SearchFilter,
  SearchQuery,
} from '../interfaces/search.js';
import { parseQuery } from './query.js';
import { docs, FTS_SQL, fieldValues, labels } from './sqlite-tables.js';
import { TABLES_SQL } from './sqlite-tables.gen.js';
import { stem, stems } from './stem.js';
import { words } from './text.js';

export { docs, fieldValues, INDEX_VERSION, labels } from './sqlite-tables.js';

/** Every table of the cache database, as SQL. */
export const SCHEMA_SQL = TABLES_SQL + FTS_SQL;

/**
 * The FTS5 table, declared as an ordinary table only so code gets typed
 * columns; drizzle cannot model a virtual table. The real one is created by
 * hand-written SQL, and a test holds the two together.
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

// Database is the only thing read from it; any schema will do.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SearchDatabase = SqliteRemoteDatabase<any>;

const quote = (word: string) => `"${word.replaceAll('"', '""')}"`;
// The stemmed columns: every column but the key, which holds the key
// unstemmed, and raw.
const STEMMED = '{title content fields links rendered}';

// The FTS5 MATCH text. Every word must match: its stem in a stemmed
// column, or the word itself as the whole key; the last word with prefix
// also as a prefix of the raw words. Each word is quoted, so quotes, '-'
// and 'OR' are plain text. null: no words.
function matchText(text: string, prefix = false): string | null {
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

// `column IN (SELECT value FROM json_each(?))`: a list as one parameter,
// so the SQL text never depends on the list's length.
const inJson = (column: SQLWrapper, values: unknown[]) =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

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

/**
 * The matching cards, in order, and their total. Key matches come first,
 * then by score, project and key; with no words, by title (ignoring
 * case), project and key. Run it in one read transaction, so the page and
 * the total agree.
 */
export async function search(
  db: SearchDatabase,
  query: SearchQuery,
): Promise<{ hits: SearchDocumentId[]; total: number }> {
  const match = matchText(query.text, query.prefix);
  const filters = query.filters ?? [];
  if ((match === null && filters.length === 0) || query.projects.length === 0)
    return { hits: [], total: 0 };
  // The words' FTS5 rows and their rank. Aliases differ from the docs
  // columns: drizzle names a subquery's fields without its alias outside it.
  const t = db
    .select({
      ftsId: sql<number>`${fts.rowid}`.as('fts_id'),
      rank: sql<number>`${BM25}`.as('fts_rank'),
    })
    .from(fts)
    .where(sql`${fts} MATCH ${match ?? ''}`)
    .as('t');
  // The cards that match, for both the page and the total. drizzle cannot
  // type a join added to a dynamic query, so the rows are typed below.
  const matching = (fields: Record<string, SQLWrapper>) => {
    const from = db
      .select(fields as never)
      .from(docs)
      .$dynamic();
    return (
      match === null ? from : from.innerJoin(t, eq(t.ftsId, docs.id))
    ).where(
      and(
        inJson(docs.prefix, query.projects),
        ...filters.map((filter) => condition(db, filter)),
      ),
    );
  };
  const order =
    match === null
      ? [sql`${docs.title} COLLATE NOCASE`, docs.prefix, docs.key]
      : [
          sql`${inJson(sql`lower(${docs.key})`, parseQuery(query.text).words)} DESC`,
          sql`${t.rank}`,
          docs.prefix,
          docs.key,
        ];
  const hits = (await matching({ project: docs.prefix, key: docs.key })
    .orderBy(...order)
    .limit(query.limit)
    .offset(query.offset)) as SearchDocumentId[];
  const [row] = (await matching({ total: count() })) as { total: number }[];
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

/** A document ready to write: made outside the write transaction. */
export type IndexedDocument = ReturnType<typeof indexDocument>;

/**
 * The rows `document` becomes. A change to what this gives needs a new
 * INDEX_VERSION. Words take time: build them before the write lock.
 */
export function indexDocument(document: SearchDocument) {
  return {
    doc: {
      prefix: document.project,
      key: document.key,
      hash: document.hash,
      title: document.title,
      cardType: document.cardType,
      state: document.workflowState,
      category: document.stateCategory,
    },
    words: ftsRow(document),
    // Lists go in as one JSON parameter, however long they are.
    labels: JSON.stringify(document.labels),
    fields: JSON.stringify(document.fields.flatMap(fieldRows)),
  };
}

/** Adds or replaces documents; run in one write transaction. */
export async function writeDocuments(
  db: SearchDatabase,
  documents: IndexedDocument[],
) {
  for (const row of documents) {
    const [{ id }] = await db
      .insert(docs)
      .values(row.doc)
      .onConflictDoUpdate({ target: [docs.prefix, docs.key], set: row.doc })
      .returning({ id: docs.id });
    await db.delete(fts).where(eq(fts.rowid, id));
    await db.delete(labels).where(eq(labels.doc, id));
    await db.delete(fieldValues).where(eq(fieldValues.doc, id));
    await insertWords(db, id, row);
  }
}

// The words, labels and field values of the docs row `id`.
async function insertWords(
  db: SearchDatabase,
  id: number,
  row: IndexedDocument,
) {
  await db.insert(fts).values({ rowid: id, ...row.words });
  await db.run(
    sql`INSERT INTO ${labels} (doc, label) SELECT ${id}, value FROM json_each(${row.labels})`,
  );
  await db.run(
    sql`INSERT INTO ${fieldValues} (doc, name, type, s, n) SELECT ${id}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(${row.fields})`,
  );
}

/**
 * Adds a document to an index that does not hold it, deleting nothing, as
 * a contentless FTS5 table needs; gives its docs row's id.
 */
export async function insertDocument(
  db: SearchDatabase,
  row: IndexedDocument,
): Promise<number> {
  const [{ id }] = await db
    .insert(docs)
    .values(row.doc)
    .returning({ id: docs.id });
  await insertWords(db, id, row);
  return id;
}

// Deleting a docs row deletes its FTS5 row (a trigger), its labels and its
// field values (foreign keys).

/** Deletes the documents `ids`. */
export async function deleteDocuments(
  db: SearchDatabase,
  ids: SearchDocumentId[],
) {
  await db
    .delete(docs)
    .where(
      sql`(${docs.prefix}, ${docs.key}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${JSON.stringify(
        ids.map(({ project, key }) => [project, key]),
      )}))`,
    );
}

/** Deletes every document of the projects not in `keep`. */
export async function keepProjects(db: SearchDatabase, keep: string[]) {
  await db.delete(docs).where(sql`NOT ${inJson(docs.prefix, keep)}`);
}

/** The hash of each document of `project`, by key. */
export async function documentHashes(db: SearchDatabase, project: string) {
  const rows = await db
    .select({ key: docs.key, hash: docs.hash })
    .from(docs)
    .where(eq(docs.prefix, project));
  return new Map(rows.map((row) => [row.key, row.hash]));
}
