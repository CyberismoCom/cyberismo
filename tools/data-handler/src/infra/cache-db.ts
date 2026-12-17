// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The per-user cache database: one SQLite file that the CLI and the app
// share in WAL mode. It holds only data that can be rebuilt from the card
// files, which stay the truth; deleting the file is safe. Each user of it
// (search, renders) owns its own tables and SQL.
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

const defaultLocation = () =>
  join(envPaths('cyberismo', { suffix: '' }).cache, 'cache.sqlite');

/** Where the cache database lives, unless a location is given. */
export function cacheDbLocation(): string {
  return process.env[CACHE_DB_ENV] || defaultLocation();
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const isBusy = (error: unknown) =>
  error instanceof Error && /database is (locked|busy)/i.test(error.message);

// busy_timeout comes first: switching to WAL needs a lock, and without a
// timeout a second process fails at once with "database is locked". The
// switch can still report the database busy, so it is tried again for a
// few seconds before the caller gives up on the file.
async function configure(connection: SqliteConnection) {
  connection.exec('PRAGMA busy_timeout = 5000');
  for (let attempt = 0; ; attempt++) {
    try {
      connection.exec('PRAGMA journal_mode = WAL');
      break;
    } catch (error) {
      if (!isBusy(error) || attempt === 8) throw error;
      await sleep(Math.min(25 * 2 ** attempt, 1000));
    }
  }
  connection.exec('PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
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

// One connection per file in a process: node:sqlite waits for a lock
// synchronously, so a second connection in the same process could block
// the event loop behind the first one's transaction.
interface Shared {
  connection: SqliteConnection;
  db: CacheDb;
  location: string;
  queue: Promise<unknown>;
  users: number;
}

const files = new Map<string, Promise<Shared>>();

function shared(connection: SqliteConnection, location: string): Shared {
  return {
    connection,
    db: drizzleOver(connection),
    location,
    queue: Promise.resolve(),
    users: 0,
  };
}

// A handle on a shared connection; closing the last handle closes it.
function handle(entry: Shared, key?: string): CacheDatabase {
  entry.users++;
  let closed = false;
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const next = entry.queue.then(work, work);
    entry.queue = next.catch(() => undefined);
    return next;
  };
  const transaction =
    (begin: string) =>
    <T>(work: (db: CacheDb) => Promise<T>) =>
      alone(async () => {
        entry.connection.exec(begin);
        try {
          const result = await work(entry.db);
          entry.connection.exec('COMMIT');
          return result;
        } catch (error) {
          try {
            entry.connection.exec('ROLLBACK');
          } catch {
            // SQLite has already rolled the transaction back.
          }
          throw error;
        }
      });
  return {
    db: entry.db,
    location: entry.location,
    read: transaction('BEGIN'),
    write: transaction('BEGIN IMMEDIATE'),
    close: () =>
      alone(async () => {
        if (closed) return;
        closed = true;
        if (--entry.users > 0) return;
        if (key !== undefined) files.delete(key);
        entry.connection.close();
      }),
  };
}

// Only the user may read the cache: it holds card text. The folder is
// made owner-only when it is created, and the default folder always; a
// folder given with a location may be shared, such as a temporary folder.
function prepareFile(location: string) {
  const folder = dirname(location);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (location === defaultLocation()) chmodSync(folder, 0o700);
  // SQLite gives the -wal and -shm files the database file's mode.
  closeSync(openSync(location, 'a', 0o600));
  chmodSync(location, 0o600);
}

async function openFile(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
  location: string,
  migrations: Migration[],
): Promise<Shared> {
  const logger = getChildLogger({ module: 'cache-db' });
  let connection: SqliteConnection | undefined;
  let reason: string;
  try {
    prepareFile(location);
    connection = nodeSqlite(DatabaseSync, location);
    await configure(connection);
    if (migrate(connection, migrations)) {
      try {
        prune(connection);
      } catch (error) {
        logger.warn(
          `Cache database ${location}: projects whose folder is gone were not removed (${error instanceof Error ? error.message : String(error)})`,
        );
      }
      return shared(connection, location);
    }
    reason = 'a newer version of Cyberismo has changed it';
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  connection?.close();
  logger.warn(
    `Cache database ${location} not used (${reason}); keeping the cache in memory`,
  );
  return openMemory(DatabaseSync, migrations);
}

async function openMemory(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
  migrations: Migration[],
): Promise<Shared> {
  const connection = nodeSqlite(DatabaseSync, MEMORY);
  await configure(connection);
  migrate(connection, migrations);
  return shared(connection, MEMORY);
}

/**
 * Opens the cache database at `location` (by default cacheDbLocation()),
 * migrates it and prunes the projects whose folder is gone. If the folder
 * cannot be created, the file cannot be opened, or a newer build has
 * migrated it, the same tables open in memory instead, with one log line,
 * and the file is left untouched. Handles on one file in a process share
 * one connection; `:memory:` always opens a database of its own.
 */
export async function openCacheDb(
  options: { location?: string; migrations?: Migration[] } = {},
): Promise<CacheDatabase> {
  const { DatabaseSync } = await loadSqlite();
  const location = options.location ?? cacheDbLocation();
  const migrations = options.migrations ?? MIGRATIONS;
  if (location === MEMORY)
    return handle(await openMemory(DatabaseSync, migrations));
  const key = resolve(location);
  let entry = files.get(key);
  if (!entry) {
    entry = openFile(DatabaseSync, location, migrations);
    files.set(key, entry);
  }
  const opened = await entry;
  // A file that fell back to memory is not shared: the next open tries
  // the file again.
  if (opened.location === MEMORY) {
    if (files.get(key) === entry) files.delete(key);
    return handle(opened);
  }
  return handle(opened, key);
}
