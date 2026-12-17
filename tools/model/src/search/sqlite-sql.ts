// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search query over the SQLite index, built with drizzle over any
// sqlite-proxy database. It lives in model, not data-handler, because the
// static site runs the same query in the browser on an exported index.
import { and, count, eq, gte, lte, sql } from 'drizzle-orm';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import type { DataType } from '../interfaces/resource-interfaces.js';
import type { SearchFilter } from '../interfaces/search.js';
import { parseQuery } from './query.js';
import { docs, fieldValues, labels } from './sqlite-tables.js';
import { stem } from './text.js';

export { docs, fieldValues, labels } from './sqlite-tables.js';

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

/** A search over the SQLite index. */
export interface SqlSearchQuery {
  /** The user's words; may be empty when filters are given. */
  text: string;
  /** The last word also matches as a prefix. */
  prefix?: boolean;
  /** The projects to search in. */
  projects: SqlSearchProject[];
  filters?: SearchFilter[];
  limit: number;
  offset: number;
}

/** A matching card. */
export interface SqlSearchHit {
  project: string;
  key: string;
  /** Higher is better; only the order matters. */
  score: number;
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

// A filter's values as stored: numbers in n for the numeric data types
// (true and 'true' are 1), text in s otherwise. A value that is no number
// of a numeric type is left out, so it matches nothing.
function storedValues(dataType: DataType, values: (string | boolean)[]) {
  if (!NUMERIC.includes(dataType)) return values.map(String);
  return values
    .map((value) =>
      value === true || value === 'true'
        ? 1
        : value === false || value === 'false'
          ? 0
          : dataType === 'boolean'
            ? NaN
            : Number(value),
    )
    .filter((value) => Number.isFinite(value));
}

const NOTHING = sql`0`;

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
      inJson(column, storedValues(filter.dataType, filter.anyOf)),
    )}`;
  if ('between' in filter) {
    // Ranges over dateTime come later; until then such a filter has the
    // wrong type for every field, and matches nothing.
    if (filter.dataType === 'dateTime') return NOTHING;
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
 * The matching cards and their total. Key matches come first, then by
 * score, project and key; with no words, by title (ignoring case),
 * project and key. Run it in one read transaction, so the page and the
 * total agree.
 */
export async function search(
  db: SearchDatabase,
  query: SqlSearchQuery,
): Promise<{ hits: SqlSearchHit[]; total: number }> {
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
