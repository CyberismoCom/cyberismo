// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { describe, expect, it } from 'vitest';

import { WorkflowCategory } from '../../src/interfaces/resource-interfaces.js';
import type { SearchFilter } from '../../src/interfaces/search.js';
import {
  matchText,
  search,
  type SqlSearchQuery,
} from '../../src/search/sqlite-sql.js';

// The SQL a query sends, and its parameters, from a database that answers
// every statement with no rows.
async function sent(query: Partial<SqlSearchQuery>) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(async (sql, params) => {
    statements.push({ sql, params });
    return { rows: [] };
  });
  await search(db, { text: '', paths: ['/p'], limit: 20, offset: 0, ...query });
  return statements;
}

describe('SQLite search SQL', () => {
  it('quotes each word, stems it, and matches the key whole', () => {
    expect(matchText('Policies "work"')).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "work" OR key: "work")',
    );
  });

  it('adds a raw prefix for the last word with prefix', () => {
    expect(matchText('policies work', true)).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "work" OR key: "work" OR raw: "work"*)',
    );
    expect(matchText('policies w', true)).toBe(
      '({title content fields links rendered}: "polici" OR key: "policies") AND ' +
        '({title content fields links rendered}: "w" OR key: "w")',
    );
    expect(matchText(' - " ')).toBeNull();
  });

  it('sends nothing without words and filters, or without projects', async () => {
    expect(await sent({})).toEqual([]);
    expect(await sent({ text: 'word', paths: [] })).toEqual([]);
  });

  it('ranks words key first, then by bm25, project and key', async () => {
    const [hits, total] = await sent({ text: 'Risk' });
    expect(hits.sql).toBe(
      'select "docs"."prefix", "docs"."key", -"fts_rank" from (select "rowid" as "fts_id", ' +
        'bm25(fts, 10, 5, 2, 2, 2, 1, 0.5) as "fts_rank" from "fts" where "fts" MATCH ?) "t" ' +
        'inner join "docs" on "docs"."id" = "fts_id" ' +
        'where "docs"."path" IN (SELECT value FROM json_each(?)) ' +
        'order by (lower("docs"."key") IN (SELECT value FROM json_each(?))) DESC, "fts_rank", "docs"."prefix", "docs"."key" ' +
        'limit ? offset ?',
    );
    expect(hits.params).toEqual([
      '({title content fields links rendered}: "risk" OR key: "risk")',
      '["/p"]',
      '["risk"]',
      20,
      0,
    ]);
    expect(total.sql).toBe(
      'select count(*) from (select "rowid" as "fts_id", ' +
        'bm25(fts, 10, 5, 2, 2, 2, 1, 0.5) as "fts_rank" from "fts" where "fts" MATCH ?) "t" ' +
        'inner join "docs" on "docs"."id" = "fts_id" ' +
        'where "docs"."path" IN (SELECT value FROM json_each(?))',
    );
  });

  it('orders empty text by title, then project and key', async () => {
    const [hits] = await sent({
      filters: [{ on: 'cardType', anyOf: ['a/cardTypes/b'] }],
    });
    expect(hits.sql).toBe(
      'select "prefix", "key", 0 from "docs" ' +
        'where ("docs"."path" IN (SELECT value FROM json_each(?)) and "docs"."card_type" IN (SELECT value FROM json_each(?))) ' +
        'order by "docs"."title", "docs"."prefix", "docs"."key" limit ? offset ?',
    );
    expect(hits.params).toEqual(['["/p"]', '["a/cardTypes/b"]', 20, 0]);
  });

  // Each filter's condition, after the paths condition.
  const condition = async (filter: SearchFilter) => {
    const [hits] = await sent({ filters: [filter] });
    const where = hits.sql.slice(
      hits.sql.indexOf(' and ') + ' and '.length,
      hits.sql.lastIndexOf(') order by'),
    );
    return { where, params: hits.params.slice(1, -2) };
  };

  it('turns each filter into one condition', async () => {
    expect(await condition({ on: 'labels', anyOf: ['x'] })).toEqual({
      where:
        '"docs"."id" in (select "doc" from "labels" where "labels"."label" IN (SELECT value FROM json_each(?)))',
      params: ['["x"]'],
    });
    expect(
      await condition({
        on: 'state',
        anyOf: [{ name: 'Draft' }, { category: WorkflowCategory.active }],
      }),
    ).toEqual({
      where:
        '("docs"."state" IN (SELECT value FROM json_each(?)) OR "docs"."category" IN (SELECT value FROM json_each(?)))',
      params: ['["Draft"]', '["active"]'],
    });
    expect(
      await condition({
        on: 'field',
        name: 'f/done',
        dataType: 'boolean',
        anyOf: [true],
      }),
    ).toEqual({
      where:
        '"docs"."id" in (select "doc" from "field_values" where ("field_values"."name" = ? and "field_values"."type" = ? and "field_values"."n" IN (SELECT value FROM json_each(?))))',
      params: ['f/done', 'boolean', '[1]'],
    });
    expect(
      await condition({
        on: 'field',
        name: 'f/due',
        dataType: 'date',
        between: ['2026-01-01', null],
      }),
    ).toEqual({
      where:
        '"docs"."id" in (select "doc" from "field_values" where ("field_values"."name" = ? and "field_values"."type" = ? and "field_values"."s" IS NOT NULL and "field_values"."s" >= ?))',
      params: ['f/due', 'date', '2026-01-01'],
    });
    expect(
      await condition({
        on: 'field',
        name: 'f/x',
        dataType: 'shortText',
        isEmpty: true,
      }),
    ).toEqual({
      where:
        '"docs"."id" in (select "doc" from "field_values" where ("field_values"."name" = ? and "field_values"."type" = ?) group by "field_values"."doc" having count("field_values"."s") + count("field_values"."n") = 0)',
      params: ['f/x', 'shortText'],
    });
  });
});
