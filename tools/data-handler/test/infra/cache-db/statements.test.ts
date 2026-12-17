// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The statement check: the safety net for the SQL drizzle cannot type-check
// (the FTS5 table, MATCH, bm25()) and for drizzle's tables drifting from
// the tables the SQL files create. A workload runs every kind of statement
// the cache database's users issue; SQLite then prepares each one against
// the real tables, and the declared tables must equal the real ones.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { WorkflowCategory, type SearchFilter } from '@cyberismo/model';
import {
  docs,
  fieldValues,
  fts,
  labels,
} from '@cyberismo/model/search/sqlite-sql';

import { openCacheDb } from '../../../src/infra/cache-db.js';
import { meta, projects } from '../../../src/infra/cache-db/schema.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { doc, field, query } from '../../search-contract/fixtures.js';

// The parameters a statement takes: its '?'s outside quotes.
const parameterCount = (sql: string) =>
  sql.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '').split('?').length - 1;

// Statements that create or drop tables, which cannot run twice.
const SCHEMA_CHANGE = /^(\s*--[^\n]*\n)*\s*(CREATE|DROP)\b/i;

const FILTERS: SearchFilter[][] = [
  [{ on: 'cardType', anyOf: ['alpha/cardTypes/page'] }],
  [{ on: 'labels', anyOf: ['a'] }],
  [
    {
      on: 'state',
      anyOf: [{ name: 'Draft' }, { category: WorkflowCategory.active }],
    },
  ],
  [{ on: 'field', name: 'f/enum', dataType: 'enum', anyOf: ['x'] }],
  [{ on: 'field', name: 'f/bool', dataType: 'boolean', anyOf: [true] }],
  ...(
    [
      [1, 2],
      [1, null],
      [null, 2],
      [null, null],
    ] as const
  ).map(([lo, hi]): SearchFilter[] => [
    { on: 'field', name: 'f/int', dataType: 'integer', between: [lo, hi] },
  ]),
  [
    {
      on: 'field',
      name: 'f/date',
      dataType: 'date',
      between: ['2026-01-01', null],
    },
  ],
  [{ on: 'field', name: 'f/text', dataType: 'shortText', isEmpty: true }],
  [{ on: 'field', name: 'f/text', dataType: 'shortText', isEmpty: false }],
  [
    { on: 'labels', anyOf: ['a'] },
    { on: 'field', name: 'f/enum', dataType: 'enum', anyOf: ['x'] },
    { on: 'state', anyOf: [{ category: WorkflowCategory.initial }] },
  ],
];

describe('statement check', () => {
  let dir: string;
  let file: string;
  const issued = new Set<string>();
  const executions: { sql: string; parameters: number }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'statements-'));
    file = join(dir, 'cache.sqlite');
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    // Wraps a statement method so each call records its SQL and parameters.
    const recorded = (method: 'run' | 'all') => {
      const original = StatementSync.prototype[method] as (
        ...args: unknown[]
      ) => unknown;
      return vi
        .spyOn(StatementSync.prototype, method)
        .mockImplementation(function (this: StatementSync, ...args: unknown[]) {
          executions.push({ sql: this.sourceSQL, parameters: args.length });
          return original.apply(this, args);
        } as never);
    };
    const run = recorded('run');
    const all = recorded('all');
    try {
      const cache = await openCacheDb({ location: file });
      const backend = await sqliteSearchBackend(
        cache,
        () => new Map([['alpha', dir]]),
      );
      await backend.upsert([
        doc('alpha', 'alpha_1', {
          title: 'Title',
          content: 'content words',
          labels: ['a'],
          fields: [
            field('f/enum', 'enum', 'x'),
            field('f/bool', 'boolean', true),
            field('f/int', 'integer', 1),
            field('f/date', 'date', '2026-01-02'),
            field('f/list', 'list', ['p', 'q']),
            field('f/text', 'shortText', null),
          ],
        }),
      ]);
      await backend.upsert([doc('alpha', 'alpha_1'), doc('alpha', 'alpha_2')]);
      await backend.knownHashes('alpha');
      for (const text of ['', 'content', 'content wo'])
        for (const filters of [undefined, ...FILTERS])
          await backend.search(query(text, { prefix: true, filters }));
      await backend.remove([{ project: 'alpha', key: 'alpha_2' }]);
      await backend.removeProject('alpha');
      await backend.reconcile([]);
      await cache.close();
    } finally {
      for (const call of prepare.mock.calls) issued.add(call[0]);
      prepare.mockRestore();
      run.mockRestore();
      all.mockRestore();
    }
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('declares every table as the SQL files create it', () => {
    const database = new DatabaseSync(file);
    try {
      const real = (name: string) =>
        (
          database.prepare(`PRAGMA table_info(${name})`).all() as {
            name: string;
            type: string;
            notnull: number;
          }[]
        ).map((column) => ({
          name: column.name,
          type: column.type.toLowerCase(),
          notNull: column.notnull === 1,
        }));
      const declared = (table: SQLiteTable) =>
        getTableConfig(table).columns.map((column) => ({
          name: column.name,
          type: column.getSQLType(),
          notNull: column.notNull,
        }));
      for (const table of [projects, meta, docs, labels, fieldValues])
        expect(declared(table), getTableConfig(table).name).toEqual(
          real(getTableConfig(table).name),
        );
      // A virtual table's columns have no types; rowid is implicit.
      expect(
        declared(fts)
          .map((column) => column.name)
          .filter((name) => name !== 'rowid'),
      ).toEqual(real('fts').map((column) => column.name));
    } finally {
      database.close();
    }
  });

  it('prepares every statement the code issued against the real tables', () => {
    expect(issued.size).toBeGreaterThan(30);
    expect([...issued].some((sql) => sql.includes('MATCH'))).toBe(true);
    const database = new DatabaseSync(file);
    try {
      const columns = new Map(
        [projects, meta, docs, labels, fieldValues, fts].map((table) => {
          const config = getTableConfig(table);
          return [
            config.name,
            new Set(config.columns.map((column) => column.name)),
          ];
        }),
      );
      for (const sql of issued) {
        if (SCHEMA_CHANGE.test(sql)) continue;
        const statement = database.prepare(sql);
        // Every result column read from a table is one the code declares.
        for (const column of statement.columns())
          if (column.table && column.column && columns.has(column.table))
            expect(
              columns.get(column.table)?.has(column.column),
              `${column.table}.${column.column} in ${sql}`,
            ).toBe(true);
      }
    } finally {
      database.close();
    }
  });

  it('gives every statement as many parameters as it takes', () => {
    expect(executions.length).toBeGreaterThan(30);
    for (const { sql, parameters } of executions)
      expect(parameters, sql).toBe(parameterCount(sql));
  });
});
