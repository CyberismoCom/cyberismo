// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// node:sqlite under drizzle's sqlite-proxy driver. The same code serves
// Node and Bun, which implements node:sqlite. Only types are imported here:
// cache-db.ts loads the module, after filtering its experimental warning.
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

/** The cache database, through drizzle. */
export type CacheDb = SqliteRemoteDatabase;

/**
 * A synchronous SQLite connection. Statements are kept prepared unless
 * `cache` is false: pass false for SQL whose text varies with a request,
 * such as a search's filters, so the cache stays a fixed set.
 */
export interface SqliteConnection {
  exec(sql: string): void;
  /** Rows as arrays of column values, in select order. */
  values(sql: string, params: unknown[], cache?: boolean): unknown[][];
  run(sql: string, params: unknown[], cache?: boolean): void;
  close(): void;
}

type Bound = Parameters<StatementSync['run']>;

/** Opens `file` (or ':memory:') with node:sqlite's DatabaseSync. */
export function nodeSqlite(
  Database: typeof DatabaseSync,
  file: string,
): SqliteConnection {
  const database = new Database(file);
  // Only the fixed statements: their text never depends on data.
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string, cache = true) => {
    let statement = statements.get(sql);
    if (!statement) {
      statement = database.prepare(sql);
      // drizzle's proxy maps columns by position.
      statement.setReturnArrays(true);
      if (cache) statements.set(sql, statement);
    }
    return statement;
  };
  return {
    exec: (sql) => database.exec(sql),
    run: (sql, params, cache) =>
      void prepare(sql, cache).run(...(params as Bound)),
    values: (sql, params, cache) =>
      prepare(sql, cache).all(...(params as Bound)) as unknown as unknown[][],
    close: () => database.close(),
  };
}

/** drizzle over a connection; `cache` as in SqliteConnection. */
export function drizzleOver(
  connection: SqliteConnection,
  cache = true,
): CacheDb {
  return drizzle(async (sql, params, method) => {
    if (method === 'run') {
      connection.run(sql, params, cache);
      return { rows: [] };
    }
    const rows = connection.values(sql, params, cache);
    // 'get' wants one row; 'all' and 'values' every row.
    return { rows: method === 'get' ? rows[0] : rows };
  });
}
