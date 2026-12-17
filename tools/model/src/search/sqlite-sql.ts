// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search query over the SQLite index, built with drizzle over any
// sqlite-proxy database, so the same code can run wherever such a database
// opens. Each query shape (which filters, which kinds) is prepared once.
import { and, count, eq, gte, inArray, lte, sql } from 'drizzle-orm';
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

/** A search over the SQLite index. */
export interface SqlSearchQuery {
  /** The user's words; may be empty when filters are given. */
  text: string;
  /** The last word also matches as a prefix. */
  prefix?: boolean;
  /** The project paths to search in. */
  paths: string[];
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

// What a query needs from the SQL: one shape per distinct combination.
type FilterShape =
  | { on: 'cardType' | 'labels' | 'state' }
  | { on: 'anyOf'; numeric: boolean }
  | { on: 'isEmpty'; empty: boolean }
  | { on: 'between'; numeric: boolean; lo: boolean; hi: boolean };

interface Plan {
  key: string;
  match: boolean;
  filters: FilterShape[];
  values: Record<string, string | number>;
}

const json = (values: unknown[]) => JSON.stringify(values);

/** The shape and parameters of a query; null when it can have no hits. */
function plan(query: SqlSearchQuery): Plan | null {
  const match = matchText(query.text, query.prefix);
  const filters = query.filters ?? [];
  if (match === null && filters.length === 0) return null;
  if (query.paths.length === 0) return null;
  const values: Record<string, string | number> = {
    paths: json(query.paths),
    limit: query.limit,
    offset: query.offset,
  };
  if (match !== null) {
    values.match = match;
    values.keys = json(parseQuery(query.text).words);
  }
  const shapes = filters.map((filter, i): FilterShape => {
    const name = (part: string) => `f${i}_${part}`;
    if (filter.on === 'state') {
      values[name('names')] = json(
        filter.anyOf.flatMap((item) => ('name' in item ? [item.name] : [])),
      );
      values[name('categories')] = json(
        filter.anyOf.flatMap((item) =>
          'category' in item ? [item.category] : [],
        ),
      );
      return { on: 'state' };
    }
    if (filter.on !== 'field') {
      values[name('values')] = json(filter.anyOf);
      return { on: filter.on };
    }
    const numeric = NUMERIC.includes(filter.dataType);
    values[name('name')] = filter.name;
    values[name('type')] = filter.dataType;
    if ('anyOf' in filter) {
      values[name('values')] = json(
        filter.anyOf.map((value) => (numeric ? Number(value) : String(value))),
      );
      return { on: 'anyOf', numeric };
    }
    if ('between' in filter) {
      const [lo, hi] = filter.between;
      if (lo !== null) values[name('lo')] = lo;
      if (hi !== null) values[name('hi')] = hi;
      return { on: 'between', numeric, lo: lo !== null, hi: hi !== null };
    }
    return { on: 'isEmpty', empty: filter.isEmpty };
  });
  const key = [
    match !== null ? 'match' : 'all',
    ...shapes.map((shape) => JSON.stringify(shape)),
  ].join('|');
  return { key, match: match !== null, filters: shapes, values };
}

const p = (name: string) => sql.placeholder(name);
// `column IN (SELECT value FROM json_each(?))`: one parameter for a list.
const inJson = (column: SQLWrapper, name: string) =>
  sql`${column} IN (SELECT value FROM json_each(${p(name)}))`;

function conditions(db: SearchDatabase, filters: FilterShape[]): SQL[] {
  const where: SQL[] = [inJson(docs.path, 'paths')];
  filters.forEach((filter, i) => {
    const name = (part: string) => `f${i}_${part}`;
    switch (filter.on) {
      case 'cardType':
        where.push(inJson(docs.cardType, name('values')));
        return;
      case 'labels':
        where.push(
          inArray(
            docs.id,
            db
              .select({ doc: labels.doc })
              .from(labels)
              .where(inJson(labels.label, name('values'))),
          ),
        );
        return;
      case 'state':
        where.push(
          sql`(${inJson(docs.state, name('names'))} OR ${inJson(docs.category, name('categories'))})`,
        );
        return;
    }
    const field = [
      eq(fieldValues.name, p(name('name'))),
      eq(fieldValues.type, p(name('type'))),
    ];
    const docsWhere = (...more: SQL[]) =>
      db
        .select({ doc: fieldValues.doc })
        .from(fieldValues)
        .where(and(...field, ...more));
    if (filter.on === 'anyOf' || filter.on === 'between') {
      const column = filter.numeric ? fieldValues.n : fieldValues.s;
      if (filter.on === 'anyOf') {
        where.push(inArray(docs.id, docsWhere(inJson(column, name('values')))));
        return;
      }
      const bounds = [sql`${column} IS NOT NULL`];
      if (filter.lo) bounds.push(gte(column, p(name('lo'))));
      if (filter.hi) bounds.push(lte(column, p(name('hi'))));
      where.push(inArray(docs.id, docsWhere(...bounds)));
      return;
    }
    // A card whose type has the field has a row for it, even when empty.
    const filled = sql`count(${fieldValues.s}) + count(${fieldValues.n})`;
    where.push(
      inArray(
        docs.id,
        docsWhere()
          .groupBy(fieldValues.doc)
          .having(filter.empty ? sql`${filled} = 0` : sql`${filled} > 0`),
      ),
    );
  });
  return where;
}

function build(db: SearchDatabase, shape: Plan) {
  const where = conditions(db, shape.filters);
  if (shape.match) {
    // Aliases differ from the docs columns: drizzle names a subquery's
    // fields without the subquery's alias outside it.
    const t = db
      .select({
        ftsId: sql<number>`${fts.rowid}`.as('fts_id'),
        rank: sql<number>`${BM25}`.as('fts_rank'),
      })
      .from(fts)
      .where(sql`${fts} MATCH ${p('match')}`)
      .as('t');
    const hits = db
      .select({
        project: docs.prefix,
        key: docs.key,
        score: sql<number>`-${t.rank}`,
      })
      .from(t)
      .innerJoin(docs, eq(docs.id, t.ftsId))
      .where(and(...where))
      .orderBy(
        sql`(lower(${docs.key}) IN (SELECT value FROM json_each(${p('keys')}))) DESC`,
        sql`${t.rank}`,
        docs.prefix,
        docs.key,
      )
      .limit(p('limit'))
      .offset(p('offset'));
    const total = db
      .select({ total: count() })
      .from(t)
      .innerJoin(docs, eq(docs.id, t.ftsId))
      .where(and(...where));
    return { hits: hits.prepare(), total: total.prepare() };
  }
  const hits = db
    .select({ project: docs.prefix, key: docs.key, score: sql<number>`0` })
    .from(docs)
    .where(and(...where))
    .orderBy(docs.title, docs.prefix, docs.key)
    .limit(p('limit'))
    .offset(p('offset'));
  const total = db
    .select({ total: count() })
    .from(docs)
    .where(and(...where));
  return { hits: hits.prepare(), total: total.prepare() };
}

type Prepared = ReturnType<typeof build>;
const prepared = new WeakMap<SearchDatabase, Map<string, Prepared>>();

/**
 * The matching cards and their total. Key matches come first, then by
 * score, project and key; with no words, by title, project and key. Run it
 * in one read transaction, so the page and the total agree.
 */
export async function search(
  db: SearchDatabase,
  query: SqlSearchQuery,
): Promise<{ hits: SqlSearchHit[]; total: number }> {
  const shape = plan(query);
  if (!shape) return { hits: [], total: 0 };
  let byShape = prepared.get(db);
  if (!byShape) prepared.set(db, (byShape = new Map()));
  let statements = byShape.get(shape.key);
  if (!statements) byShape.set(shape.key, (statements = build(db, shape)));
  const hits = await statements.hits.all(shape.values);
  const [row] = await statements.total.all(shape.values);
  return {
    hits: hits.map(({ project, key, score }) => ({ project, key, score })),
    total: row?.total ?? 0,
  };
}
