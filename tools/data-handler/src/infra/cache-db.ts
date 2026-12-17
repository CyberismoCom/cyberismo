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
  constants,
  existsSync,
  fchmodSync,
  mkdirSync,
  openSync,
  realpathSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import envPaths from 'env-paths';
import { INDEX_VERSION, SCHEMA_SQL } from '@cyberismo/model/search/sqlite-sql';

import { getChildLogger } from '../shared/utils/log-utils.js';
import {
  type CacheDb,
  drizzleOver,
  nodeSqlite,
  type SqliteConnection,
} from './cache-db/node-driver.js';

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

const shortHash = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 12);

/** The version of a schema and index: a short hash of both. */
export const cacheVersion = (sql: string, indexVersion: number) =>
  shortHash(`${sql}\0${indexVersion}`);

/**
 * This build's cache version. Each version has a file of its own, so
 * builds with different schemas never share one, and nothing is migrated:
 * a new version starts with an empty cache.
 */
export const CACHE_VERSION = cacheVersion(SCHEMA_SQL, INDEX_VERSION);

// A path as one name however it is spelled: its real path once it exists.
function realPath(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * This build's file in `folder` for the project directory at `root`: one
 * file per directory, so two directories never share an index.
 */
export const cacheFile = (folder: string, root: string) =>
  join(folder, `cache-${CACHE_VERSION}-${shortHash(realPath(root))}.sqlite`);

const MEMORY = ':memory:';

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
// is only read, and never waits for another process's write. A
// user_version other than 0 (new) or 1 (created) is no file of ours.
function createSchema(connection: SqliteConnection) {
  const version = () => {
    const [[value]] = connection.values('PRAGMA user_version', []);
    if (value !== 0 && value !== 1)
      throw new Error(`unexpected user_version ${value}`);
    return value;
  };
  if (version() === 1) return;
  connection.exec('BEGIN IMMEDIATE');
  try {
    // Another process may have created them while this one waited.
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
}

// An open or opening connection, and the handles that hold it. A handle is
// counted before its open is awaited, so a last close running meanwhile
// cannot close the connection under it.
interface Slot {
  opened: Promise<Shared>;
  users: number;
  key?: string;
}

const files = new Map<string, Slot>();

function shared(connection: SqliteConnection, location: string): Shared {
  return {
    connection,
    db: drizzleOver(connection),
    location,
    queue: Promise.resolve(),
  };
}

// A handle on a shared connection; closing the last handle closes it.
function handle(entry: Shared, slot: Slot): CacheDatabase {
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
        if (--slot.users > 0) return;
        if (slot.key !== undefined && files.get(slot.key) === slot)
          files.delete(slot.key);
        entry.connection.close();
      }),
  };
}

// Only the user may read the cache: it holds card text. The folder is
// made owner-only when it is created, and the default folder always; a
// folder given in CYBERISMO_CACHE_DIR may be shared, such as a temporary
// folder. Only the file's own name is opened, and never through a link.
// SQLite gives the -wal and -shm files the file's mode.
function prepareFile(file: string) {
  // O_NOFOLLOW refuses a link with ELOOP; Windows has no such flag.
  const { O_APPEND, O_CREAT, O_NOFOLLOW = 0, O_WRONLY } = constants;
  const fd = openSync(file, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
}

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
  file: string,
): Promise<Shared> {
  const logger = getChildLogger({ module: 'cache-db' });
  let connection: SqliteConnection;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (folder === defaultFolder()) chmodSync(folder, 0o700);
    prepareFile(file);
    connection = await openConnection(DatabaseSync, file);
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
  return shared(connection, file);
}

async function openMemory(
  DatabaseSync: typeof NodeSqlite.DatabaseSync,
): Promise<Shared> {
  return shared(await openConnection(DatabaseSync, MEMORY), MEMORY);
}

/**
 * Opens this build's cache file for the project directory at `root`
 * (cacheFile()) in `folder`, by default CYBERISMO_CACHE_DIR or the user's
 * cache folder, creates its tables if it is new, and prunes the projects
 * whose folder is gone. If the folder or the file cannot be opened, or the
 * file is damaged or not ours, the same tables open in memory instead,
 * with one log line, and the file is left alone. Handles on one file in a
 * process share one connection. `{ memory: true }`, for tests, always
 * opens a database of its own.
 */
export async function openCacheDb(
  options: { root: string; folder?: string } | { memory: true },
): Promise<CacheDatabase> {
  const { DatabaseSync } = await loadSqlite();
  if ('memory' in options) {
    const slot: Slot = { opened: openMemory(DatabaseSync), users: 1 };
    return handle(await slot.opened, slot);
  }
  const folder =
    options.folder ?? (process.env[CACHE_DIR_ENV] || defaultFolder());
  const file = cacheFile(folder, options.root);
  const key = join(realPath(folder), basename(file));
  let slot = files.get(key);
  if (!slot) {
    slot = { opened: openFile(DatabaseSync, folder, file), users: 0, key };
    files.set(key, slot);
  }
  slot.users++;
  try {
    return handle(await slot.opened, slot);
  } catch (error) {
    // A failed open is not kept: the next open tries again.
    if (--slot.users === 0 && files.get(key) === slot) files.delete(key);
    throw error;
  }
}
