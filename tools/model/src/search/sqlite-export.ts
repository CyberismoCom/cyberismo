// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search index a static site publishes: one SQLite file per project,
// with the server's index tables (a contentless FTS5 table), plus each
// card's text for the hits and the filter menus. The export writes it in
// Node; the site reads it in the browser with sqlite-wasm, through the same
// drizzle code.
import { sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { WorkflowCategory } from '../interfaces/resource-interfaces.js';
import type {
  SearchDocument,
  SearchDocumentId,
  SearchFilterOptions,
} from '../interfaces/search.js';
import type { HitPart } from './match.js';
import {
  docs,
  indexDocument,
  insertDocument,
  type SearchDatabase,
} from './sqlite-sql.js';
import { EXPORT_FTS_SQL } from './sqlite-tables.js';
import { TABLES_SQL } from './sqlite-tables.gen.js';

/** What a hit shows of each card besides its docs row. */
export const hitTexts = sqliteTable('hit_texts', {
  doc: integer('doc').primaryKey(),
  cardTypeLabel: text('card_type_label').notNull(),
  /** The card's parts as JSON, in the snippet rule's order (HitPart[]). */
  parts: text('parts').notNull(),
});

/**
 * What the filter menus offer, as JSON (SearchFilterOptions): for no card
 * type (card_type ''), then for each card type alone, in the project's
 * order.
 */
export const filterOptionRows = sqliteTable('filter_options', {
  cardType: text('card_type').primaryKey(),
  options: text('options').notNull(),
});

/** Every table of an exported index, as SQL. */
export const EXPORT_SCHEMA_SQL = `${TABLES_SQL}${EXPORT_FTS_SQL}
CREATE TABLE hit_texts (
  doc integer PRIMARY KEY NOT NULL REFERENCES docs(id),
  card_type_label text NOT NULL,
  parts text NOT NULL
);
CREATE TABLE filter_options (
  card_type text PRIMARY KEY NOT NULL,
  options text NOT NULL
);
`;

/**
 * drizzle over a synchronous connection that gives rows as arrays of
 * column values, in select order: how the site reads the index with
 * sqlite-wasm.
 */
export function proxyDatabase(
  values: (sql: string, params: unknown[]) => unknown[][],
): SearchDatabase {
  return drizzle(async (sql, params, method) => {
    const rows = values(sql, params);
    // 'get' wants one row; 'all' and 'values' every row.
    return { rows: method === 'get' ? rows[0] : rows };
  });
}

/** A card as the exported index holds it. */
export interface ExportedCard {
  document: SearchDocument;
  cardTypeLabel: string;
  parts: HitPart[];
}

/**
 * Writes the cards and the filter options into an empty exported index.
 * @param options The options for no card type, then each card type's.
 */
export async function writeExport(
  db: SearchDatabase,
  cards: ExportedCard[],
  options: {
    all: SearchFilterOptions;
    byCardType: Map<string, SearchFilterOptions>;
  },
) {
  for (const card of cards) {
    const id = await insertDocument(db, indexDocument(card.document));
    await db.insert(hitTexts).values({
      doc: id,
      cardTypeLabel: card.cardTypeLabel,
      parts: JSON.stringify(card.parts),
    });
  }
  for (const [cardType, value] of [
    ['', options.all] as const,
    ...options.byCardType,
  ])
    await db
      .insert(filterOptionRows)
      .values({ cardType, options: JSON.stringify(value) });
  // Merges the words into one tree per column: a smaller file.
  await db.run(sql`INSERT INTO fts(fts) VALUES ('optimize')`);
}

/** A found card's row and texts. */
export interface ExportedHit {
  key: string;
  title: string;
  cardType: string;
  workflowState: string;
  stateCategory: WorkflowCategory;
  cardTypeLabel: string;
  parts: HitPart[];
}

/** The rows of the cards `ids`, in their order. */
export async function exportedHits(
  db: SearchDatabase,
  ids: SearchDocumentId[],
): Promise<ExportedHit[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      prefix: docs.prefix,
      key: docs.key,
      title: docs.title,
      cardType: docs.cardType,
      workflowState: docs.state,
      stateCategory: docs.category,
      cardTypeLabel: hitTexts.cardTypeLabel,
      parts: hitTexts.parts,
    })
    .from(docs)
    .innerJoin(hitTexts, sql`${hitTexts.doc} = ${docs.id}`)
    .where(
      sql`(${docs.prefix}, ${docs.key}) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${JSON.stringify(
        ids.map(({ project, key }) => [project, key]),
      )}))`,
    );
  const byId = new Map(rows.map((row) => [`${row.prefix}\0${row.key}`, row]));
  return ids.flatMap(({ project, key }) => {
    const row = byId.get(`${project}\0${key}`);
    if (!row) return [];
    return [
      {
        key: row.key,
        title: row.title,
        cardType: row.cardType,
        workflowState: row.workflowState,
        stateCategory: row.stateCategory as WorkflowCategory,
        cardTypeLabel: row.cardTypeLabel,
        parts: JSON.parse(row.parts) as HitPart[],
      },
    ];
  });
}

const CATEGORIES = [
  WorkflowCategory.initial,
  WorkflowCategory.active,
  WorkflowCategory.closed,
  WorkflowCategory.none,
];

/**
 * What the filter menus offer for `cardTypes`, as the server's filter
 * options give it for the exported project: with several card types, the
 * states of each, in the project's order; with one, also its fields.
 */
export async function exportedFilterOptions(
  db: SearchDatabase,
  cardTypes?: string[],
): Promise<SearchFilterOptions> {
  const rows = await db
    .select()
    .from(filterOptionRows)
    .orderBy(sql`rowid`);
  const parsed = new Map(
    rows.map((row) => [
      row.cardType,
      JSON.parse(row.options) as SearchFilterOptions,
    ]),
  );
  const all = parsed.get('')!;
  if (!cardTypes?.length) return all;
  if (cardTypes.length === 1)
    return parsed.get(cardTypes[0]) ?? { ...all, states: [], fields: [] };
  const states = new Map(
    CATEGORIES.map((category) => [category, new Set<string>()]),
  );
  for (const [cardType, options] of parsed)
    if (cardType && cardTypes.includes(cardType))
      for (const { category, options: names } of options.states)
        for (const { value } of names) states.get(category)!.add(value);
  return {
    cardTypes: all.cardTypes,
    labels: all.labels,
    states: CATEGORIES.filter((category) => states.get(category)!.size).map(
      (category) => ({
        category,
        options: [...states.get(category)!].map((name) => ({
          value: name,
          label: name,
        })),
      }),
    ),
  };
}
