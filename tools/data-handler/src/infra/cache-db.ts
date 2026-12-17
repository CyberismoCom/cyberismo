// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The per-user cache database: one SQLite file that the CLI and the app
// share in WAL mode. It holds only data that can be rebuilt from the card
// files, which stay the truth; deleting the file is safe. Each user of it
// (search, renders) owns its own tables and SQL.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import envPaths from 'env-paths';

import { getChildLogger } from '../shared/utils/log-utils.js';
import {
  type CacheDb,
  drizzleOver,
  nodeSqlite,
  type SqliteConnection,
} from './cache-db/node-driver.js';
import { TABLES_SQL } from './cache-db/schema.gen.js';
import { FTS_SQL, INDEX_VERSION } from './cache-db/schema.js';

export type { CacheDb } from './cache-db/node-driver.js';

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

/** Overrides the cache folder; for tests and CI. */
export const CACHE_DIR_ENV = 'CYBERISMO_CACHE_DIR';

/** Every table of the cache database. */
export const SCHEMA_SQL = TABLES_SQL + FTS_SQL;

/** The version of a schema and index: a short hash of both. */
export const cacheVersion = (sql: string, indexVersion: number) =>
  createHash('sha256')
    .update(`${sql}\0${indexVersion}`)
    .digest('hex')
    .slice(0, 12);

/**
 * This build's cache version. Each version has a file of its own, so
 * builds with different schemas never share one, and nothing is migrated:
 * a new version starts with an empty cache.
 */
export const CACHE_VERSION = cacheVersion(SCHEMA_SQL, INDEX_VERSION);

/** This build's file in `folder`. */
export const cacheFile = (folder: string) =>
  join(folder, `cache-${CACHE_VERSION}.sqlite`);

const MEMORY = ':memory:';
const DAY = 24 * 60 * 60 * 1000;
// Other versions' files are kept this long after their last use, for a
// build that still runs.
const KEEP_OTHERS = 7 * DAY;

const defaultFolder = () => envPaths('cyberismo', { suffix: '' }).cache;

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

// Creates the tables in a new file. A file that has them, the usual case,
// is only read, and never waits for another process's write.
function createSchema(connection: SqliteConnection) {
  const version = () =>
    connection.values('PRAGMA user_version', [])[0][0] as number;
  if (version() !== 0) return;
  connection.exec('BEGIN IMMEDIATE');
  try {
    if (version() === 0) {
      connection.exec(SCHEMA_SQL);
      connection.exec('PRAGMA user_version = 1');
    }
    connection.exec('COMMIT');
  } catch (error) {
    connection.exec('ROLLBACK');
    throw error;
  }
}

// Removes the other versions' files that no build has used for a week,
// with their -wal and -shm files. A file in use is touched every day.
function removeStaleFiles(folder: string, own: string) {
  try {
    for (const name of readdirSync(folder)) {
      const file = join(folder, name);
      if (!/^cache-[0-9a-f]+\.sqlite$/.test(name) || file === own) continue;
      try {
        if (Date.now() - statSync(file).mtimeMs < KEEP_OTHERS) continue;
        for (const suffix of ['', '-wal', '-shm'])
          rmSync(file + suffix, { force: true });
      } catch {
        // Another process may be removing it.
      }
    }
  } catch {
    // The cleanup is only tidying.
  }
}

// WAL commits leave the file's time alone, so a file in use is touched
// at open and every day while open.
function touch(file: string) {
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch {
    // Only the cleanup reads the time.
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
  timer?: NodeJS.Timeout;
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
        clearInterval(entry.timer);
        entry.connection.close();
      }),
  };
}

// Only the user may read the cache: it holds card text. The folder is
// made owner-only when it is created, and the default folder always; a
// folder given in CYBERISMO_CACHE_DIR may be shared, such as a temporary
// folder. SQLite gives the -wal and -shm files the file's mode.
function prepareFile(folder: string, file: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (folder === defaultFolder()) chmodSync(folder, 0o700);
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);
}

const isDamaged = (error: unknown) =>
  error instanceof Error &&
  /file is not a database|database disk image is malformed/i.test(
    error.message,
  );

async function openConnection(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
  file: string,
) {
  const connection = nodeSqlite(DatabaseSync, file);
  try {
    await configure(connection);
    createSchema(connection);
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

async function openFile(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
  folder: string,
): Promise<Shared> {
  const logger = getChildLogger({ module: 'cache-db' });
  const file = cacheFile(folder);
  let connection: SqliteConnection;
  try {
    prepareFile(folder, file);
    try {
      connection = await openConnection(DatabaseSync, file);
    } catch (error) {
      // A damaged file only holds what can be built again.
      if (!isDamaged(error)) throw error;
      for (const suffix of ['', '-wal', '-shm'])
        rmSync(file + suffix, { force: true });
      prepareFile(folder, file);
      connection = await openConnection(DatabaseSync, file);
    }
  } catch (error) {
    logger.warn(
      `Cache database ${file} not used (${error instanceof Error ? error.message : String(error)}); keeping the cache in memory`,
    );
    return openMemory(DatabaseSync);
  }
  try {
    prune(connection);
  } catch (error) {
    logger.warn(
      `Cache database ${file}: projects whose folder is gone were not removed (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  removeStaleFiles(folder, file);
  touch(file);
  const entry = shared(connection, file);
  entry.timer = setInterval(() => touch(file), DAY).unref();
  return entry;
}

async function openMemory(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
): Promise<Shared> {
  return shared(await openConnection(DatabaseSync, MEMORY), MEMORY);
}

/**
 * Opens this build's cache file (cacheFile()) in `folder`, by default
 * CYBERISMO_CACHE_DIR or the user's cache folder, creates its tables if it
 * is new, prunes the projects whose folder is gone, and removes other
 * versions' files unused for a week. If the folder or the file cannot be
 * opened, the same tables open in memory instead, with one log line; a
 * damaged file is deleted and created again. Handles on one file in a
 * process share one connection. `{ memory: true }`, for tests, always
 * opens a database of its own.
 */
export async function openCacheDb(
  options: { folder?: string } | { memory: true } = {},
): Promise<CacheDatabase> {
  const { DatabaseSync } = await loadSqlite();
  if ('memory' in options) return handle(await openMemory(DatabaseSync));
  const folder =
    options.folder ?? (process.env[CACHE_DIR_ENV] || defaultFolder());
  const key = resolve(cacheFile(folder));
  let entry = files.get(key);
  if (!entry) {
    entry = openFile(DatabaseSync, folder);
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
