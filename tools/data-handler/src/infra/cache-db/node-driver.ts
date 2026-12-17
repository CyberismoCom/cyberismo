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

/** A synchronous SQLite connection with a statement cache. */
export interface SqliteConnection {
  exec(sql: string): void;
  /** Rows as arrays of column values, in select order. */
  values(sql: string, params: unknown[]): unknown[][];
  run(sql: string, params: unknown[]): void;
  close(): void;
}

type Bound = Parameters<StatementSync['run']>;

// The prepared statements kept per connection. The code's statements are
// a fixed set; the bound keeps any other SQL from growing it without end.
const STATEMENT_CACHE_SIZE = 200;

/** Opens `file` (or ':memory:') with node:sqlite's DatabaseSync. */
export function nodeSqlite(
  Database: typeof DatabaseSync,
  file: string,
): SqliteConnection {
  const database = new Database(file);
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string) => {
    let statement = statements.get(sql);
    if (statement) {
      // Most recently used last, so the oldest is the first to go.
      statements.delete(sql);
    } else {
      statement = database.prepare(sql);
      // drizzle's proxy maps columns by position.
      statement.setReturnArrays(true);
      if (statements.size >= STATEMENT_CACHE_SIZE)
        statements.delete(statements.keys().next().value!);
    }
    statements.set(sql, statement);
    return statement;
  };
  return {
    exec: (sql) => database.exec(sql),
    run: (sql, params) => void prepare(sql).run(...(params as Bound)),
    values: (sql, params) =>
      prepare(sql).all(...(params as Bound)) as unknown as unknown[][],
    close: () => database.close(),
  };
}

/** drizzle over a connection. */
export function drizzleOver(connection: SqliteConnection): CacheDb {
  return drizzle(async (sql, params, method) => {
    if (method === 'run') {
      connection.run(sql, params);
      return { rows: [] };
    }
    const rows = connection.values(sql, params);
    // 'get' wants one row; 'all' and 'values' every row.
    return { rows: method === 'get' ? rows[0] : rows };
  });
}
