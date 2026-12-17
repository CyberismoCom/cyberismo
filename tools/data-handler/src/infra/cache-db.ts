// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The per-user cache database: one SQLite file that the CLI and the app
// share in WAL mode. It holds only data that can be rebuilt from the card
// files, which stay the truth; deleting the file is safe. Each user of it
// (search, renders) owns its own tables and SQL.
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import envPaths from 'env-paths';

import { getChildLogger } from '../shared/utils/log-utils.js';
import { MIGRATIONS } from './cache-db/migrations.gen.js';
import {
  type CacheDb,
  drizzleOver,
  nodeSqlite,
  type SqliteConnection,
} from './cache-db/node-driver.js';

export type { CacheDb } from './cache-db/node-driver.js';

/** One migration of the cache database's own tables, matched by name. */
export interface Migration {
  name: string;
  sql: string[];
}

/** An open cache database. */
export interface CacheDatabase {
  readonly db: CacheDb;
  /** The file, or ':memory:'. */
  readonly location: string;
  /**
   * Runs `work` in one read transaction. Work runs one at a time on the
   * connection, since drizzle's driver is asynchronous: nothing else may
   * use the connection inside a transaction.
   */
  read<T>(work: (db: CacheDb) => Promise<T>): Promise<T>;
  /** Runs `work` in one write transaction (BEGIN IMMEDIATE). */
  write<T>(work: (db: CacheDb) => Promise<T>): Promise<T>;
  /** Closes the connection once the running work has ended; closing again does nothing. */
  close(): Promise<void>;
}

/** Overrides the file's location with a path or ':memory:'; for tests and CI. */
export const CACHE_DB_ENV = 'CYBERISMO_CACHE_DB';

const MEMORY = ':memory:';

/** Where the cache database lives, unless a location is given. */
export function cacheDbLocation(): string {
  return (
    process.env[CACHE_DB_ENV] ||
    join(envPaths('cyberismo', { suffix: '' }).cache, 'cache.sqlite')
  );
}

let sqlite: Promise<typeof NodeSqlite> | undefined;

// Node 22 warns that SQLite is experimental when node:sqlite first loads.
// The warning would reach every CLI user's terminal, so that one is dropped.
function loadSqlite() {
  sqlite ??= (async () => {
    const emitWarning = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const message = typeof warning === 'string' ? warning : warning.message;
      if (message.startsWith('SQLite is an experimental feature')) return;
      return (emitWarning as (...args: unknown[]) => void).call(
        process,
        warning,
        ...rest,
      );
    }) as typeof process.emitWarning;
    try {
      return await import('node:sqlite');
    } finally {
      process.emitWarning = emitWarning;
    }
  })();
  return sqlite;
}

// busy_timeout comes first: switching to WAL needs a lock, and without a
// timeout a second process fails at once with "database is locked".
function configure(connection: SqliteConnection) {
  connection.exec(
    'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; ' +
      'PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;',
  );
}

const appliedNames = (connection: SqliteConnection) =>
  connection.values(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migrations'",
    [],
  ).length === 0
    ? new Set<string>()
    : new Set(
        connection
          .values('SELECT name FROM migrations', [])
          .map(([name]) => name as string),
      );

/**
 * Applies the missing migrations, in order, matched by name.
 * @returns false when the file holds a migration this build does not know;
 *   it is then left as it was.
 */
export function migrate(
  connection: SqliteConnection,
  migrations: Migration[],
): boolean {
  const known = new Set(migrations.map((migration) => migration.name));
  const unknown = (applied: Set<string>) =>
    [...applied].some((name) => !known.has(name));
  // Read first, without the write lock: a file that is up to date, the
  // usual case, never waits for another process's write.
  let applied = appliedNames(connection);
  if (unknown(applied)) return false;
  if (migrations.every((migration) => applied.has(migration.name))) return true;
  connection.exec('BEGIN IMMEDIATE');
  try {
    connection.exec(
      'CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    applied = appliedNames(connection);
    if (unknown(applied)) {
      connection.exec('ROLLBACK');
      return false;
    }
    for (const migration of migrations) {
      if (applied.has(migration.name)) continue;
      for (const statement of migration.sql) connection.exec(statement);
      connection.run(
        'INSERT INTO migrations (name, applied_at) VALUES (?, ?)',
        [migration.name, Date.now()],
      );
    }
    connection.exec('COMMIT');
    return true;
  } catch (error) {
    connection.exec('ROLLBACK');
    throw error;
  }
}

// Drops the projects whose folder is gone, with every row keyed by them.
function prune(connection: SqliteConnection) {
  const gone = connection
    .values('SELECT path FROM projects', [])
    .map(([path]) => path as string)
    .filter((path) => !existsSync(path));
  if (gone.length === 0) return;
  connection.exec('BEGIN IMMEDIATE');
  try {
    connection.run(
      'DELETE FROM projects WHERE path IN (SELECT value FROM json_each(?))',
      [JSON.stringify(gone)],
    );
    connection.exec('COMMIT');
  } catch (error) {
    connection.exec('ROLLBACK');
    throw error;
  }
}

function cacheDatabase(
  connection: SqliteConnection,
  location: string,
): CacheDatabase {
  const db = drizzleOver(connection);
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const transaction =
    (begin: string) =>
    <T>(work: (db: CacheDb) => Promise<T>) =>
      alone(async () => {
        connection.exec(begin);
        try {
          const result = await work(db);
          connection.exec('COMMIT');
          return result;
        } catch (error) {
          try {
            connection.exec('ROLLBACK');
          } catch {
            // SQLite has already rolled the transaction back.
          }
          throw error;
        }
      });
  return {
    db,
    location,
    read: transaction('BEGIN'),
    write: transaction('BEGIN IMMEDIATE'),
    close: () =>
      alone(async () => {
        if (!closed) connection.close();
        closed = true;
      }),
  };
}

/**
 * Opens the cache database at `location` (by default cacheDbLocation()),
 * migrates it and prunes the projects whose folder is gone. If the folder
 * cannot be created, the file cannot be opened, or a newer build has
 * migrated it, the same tables open in memory instead, with one log line,
 * and the file is left untouched.
 */
export async function openCacheDb(
  options: { location?: string; migrations?: Migration[] } = {},
): Promise<CacheDatabase> {
  const { DatabaseSync } = await loadSqlite();
  const location = options.location ?? cacheDbLocation();
  const migrations = options.migrations ?? MIGRATIONS;
  if (location !== MEMORY) {
    let connection: SqliteConnection | undefined;
    let reason: string;
    try {
      mkdirSync(dirname(location), { recursive: true });
      connection = nodeSqlite(DatabaseSync, location);
      configure(connection);
      if (migrate(connection, migrations)) {
        prune(connection);
        return cacheDatabase(connection, location);
      }
      reason = 'a newer version of Cyberismo has changed it';
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    connection?.close();
    getChildLogger({ module: 'cache-db' }).warn(
      `Cache database ${location} not used (${reason}); keeping the cache in memory`,
    );
  }
  const connection = nodeSqlite(DatabaseSync, MEMORY);
  configure(connection);
  migrate(connection, migrations);
  return cacheDatabase(connection, MEMORY);
}
