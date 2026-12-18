// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The cache database of a project directory: one SQLite file per directory
// and version, in WAL mode. It holds only data that can be rebuilt from the
// card files, which stay the truth; deleting the file is safe. The tables
// and SQL are in @cyberismo/model/search/sqlite-*; this module only opens
// the file.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
  /** The file, or ':memory:'. */
  readonly location: string;
  /**
   * Runs `work` in one read transaction. Work runs one at a time on the
   * connection, since drizzle's driver is asynchronous: nothing else may
   * use the connection inside a transaction. Statements stay prepared for
   * the next call; with `cacheStatements: false` they are prepared for
   * this call only, for SQL whose text varies with the request.
   */
  read<T>(
    work: (db: CacheDb) => Promise<T>,
    options?: { cacheStatements?: boolean },
  ): Promise<T>;
  /** Runs `work` in one write transaction (BEGIN IMMEDIATE). */
  write<T>(work: (db: CacheDb) => Promise<T>): Promise<T>;
  /** Closes the connection once the running work has ended; closing again does nothing. */
  close(): Promise<void>;
}

/** Overrides the cache folder; for tests and CI. */
export const CACHE_DIR_ENV = 'CYBERISMO_CACHE_DIR';

const shortHash = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * This build's cache version: a short hash of the schema and the index
 * version. Each version has a file of its own, so builds with different
 * schemas never share one, and nothing is migrated: a new version starts
 * with an empty cache.
 */
export const CACHE_VERSION = shortHash(`${SCHEMA_SQL}\0${INDEX_VERSION}`);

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

// busy_timeout comes before the switch to WAL, which needs a lock.
function configure(connection: SqliteConnection) {
  connection.exec('PRAGMA busy_timeout = 5000');
  connection.exec('PRAGMA journal_mode = WAL');
  connection.exec('PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
}

// Creates the tables in a new file. A file that has them, the usual case,
// is only read. A user_version other than 0 (new) or 1 (created) is no
// file of ours.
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
    // Another opener may have created them while this one waited.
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

function open(DatabaseSync: typeof NodeSqlite.DatabaseSync, file: string) {
  const connection = nodeSqlite(DatabaseSync, file);
  try {
    configure(connection);
    createSchema(connection);
    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

// Only the user may read the cache: it holds card text. The folder is
// made owner-only when it is created, and the default folder always; a
// folder given in CYBERISMO_CACHE_DIR is refused unless it is the user's
// and only the user may write to it. Only the file's own name is opened, and never through a link
// (O_NOFOLLOW; Windows has no such flag). SQLite gives the -wal and -shm
// files the file's mode.
function prepareFile(folder: string, file: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (folder === defaultFolder()) chmodSync(folder, 0o700);
  // SQLite makes the -wal and -shm files without such care, so the folder
  // must be the user's alone. Windows has no such modes.
  if (process.platform !== 'win32') {
    const { uid, mode } = statSync(folder);
    if (uid !== process.getuid?.() || (mode & 0o022) !== 0)
      throw new Error(
        'the folder is not owned by the user or others may write to it',
      );
  }
  const { O_APPEND, O_CREAT, O_NOFOLLOW = 0, O_WRONLY } = constants;
  const fd = openSync(file, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
  } finally {
    closeSync(fd);
  }
}

// A handle on one connection; work runs one transaction at a time.
function handle(connection: SqliteConnection, location: string): CacheDatabase {
  const db = drizzleOver(connection);
  const uncached = drizzleOver(connection, false);
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const transaction =
    (begin: string) =>
    <T>(
      work: (db: CacheDb) => Promise<T>,
      options: { cacheStatements?: boolean } = {},
    ) =>
      alone(async () => {
        connection.exec(begin);
        try {
          const result = await work(
            options.cacheStatements === false ? uncached : db,
          );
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
    location,
    read: transaction('BEGIN'),
    write: transaction('BEGIN IMMEDIATE'),
    close: () =>
      alone(async () => {
        if (closed) return;
        closed = true;
        connection.close();
      }),
  };
}

/**
 * Opens this build's cache file for the project directory at `root`
 * (cacheFile()) in `folder`, by default CYBERISMO_CACHE_DIR or the user's
 * cache folder, and creates its tables if it is new. If the folder or the
 * file cannot be opened, or the file is damaged or not ours, the same
 * tables open in memory instead, with one log line, and the file is left
 * alone. Open it once per directory and pass the handle on.
 * `{ memory: true }`, for tests, opens in memory.
 */
export async function openCacheDb(
  options: { root: string; folder?: string } | { memory: true },
): Promise<CacheDatabase> {
  const { DatabaseSync } = await loadSqlite();
  if ('memory' in options) return handle(open(DatabaseSync, MEMORY), MEMORY);
  const folder =
    options.folder ?? (process.env[CACHE_DIR_ENV] || defaultFolder());
  const file = cacheFile(folder, options.root);
  try {
    prepareFile(folder, file);
    return handle(open(DatabaseSync, file), file);
  } catch (error) {
    getChildLogger({ module: 'cache-db' }).warn(
      `Cache database ${file} not used (${error instanceof Error ? error.message : String(error)}); keeping the cache in memory`,
    );
    return handle(open(DatabaseSync, MEMORY), MEMORY);
  }
}

/**
 * A new SQLite database with the tables `schema`, filled by `work` in one
 * transaction, as the file's bytes: for a file written once and then
 * shipped, such as a static site's search index. It is built in a
 * temporary folder, which is removed.
 */
export async function sqliteFileBytes(
  schema: string,
  work: (db: CacheDb) => Promise<void>,
): Promise<Uint8Array> {
  const { DatabaseSync } = await loadSqlite();
  const folder = await mkdtemp(join(tmpdir(), 'cyberismo-sqlite-'));
  try {
    const file = join(folder, 'database.sqlite');
    const connection = nodeSqlite(DatabaseSync, file);
    try {
      connection.exec(schema);
      connection.exec('BEGIN');
      try {
        await work(drizzleOver(connection, false));
        connection.exec('COMMIT');
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
      connection.exec('VACUUM');
    } finally {
      connection.close();
    }
    return new Uint8Array(await readFile(file));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
