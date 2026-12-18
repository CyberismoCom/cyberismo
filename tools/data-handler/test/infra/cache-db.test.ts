// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type CacheDatabase,
  cacheFile,
  CACHE_VERSION,
  openCacheDb,
} from '../../src/infra/cache-db.js';

// The project directory the tests' cache belongs to.
const ROOT = resolve('/work/directory');

// A new process runs the built module, as the CLI and the app do.
const CACHE_DB = pathToFileURL(
  resolve(import.meta.dirname, '../../dist/infra/cache-db.js'),
).href;

// Opens the cache database in `folder` in a new Node process; resolves
// with where it opened and what the process wrote to stderr.
function openInProcess(folder: string) {
  const script = `
    const { openCacheDb } = await import(${JSON.stringify(CACHE_DB)});
    const cache = await openCacheDb({ root: ${JSON.stringify(ROOT)}, folder: ${JSON.stringify(folder)} });
    await cache.close();
    console.log(JSON.stringify({ location: cache.location }));`;
  return new Promise<{ location: string; stderr: string }>((resolve, reject) =>
    execFile(
      process.execPath,
      ['--input-type=module', '-e', script],
      (error, stdout, stderr) =>
        error ? reject(error) : resolve({ ...JSON.parse(stdout), stderr }),
    ),
  );
}

describe('cache database', () => {
  let dir: string;
  let file: string;
  const opened: CacheDatabase[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cache-db-'));
    file = cacheFile(dir, ROOT);
  });

  afterEach(async () => {
    for (const cache of opened.splice(0)) await cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open() {
    const cache = await openCacheDb({ root: ROOT, folder: dir });
    opened.push(cache);
    return cache;
  }

  function inFile<T>(read: (database: DatabaseSync) => T): T {
    const database = new DatabaseSync(file);
    try {
      return read(database);
    } finally {
      database.close();
    }
  }

  const tables = () =>
    inFile((database) =>
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
    );

  it('names the file by the version and the project directory', () => {
    expect(file).toMatch(
      new RegExp(`cache-${CACHE_VERSION}-[0-9a-f]{12}\\.sqlite$`),
    );
    expect(CACHE_VERSION).toMatch(/^[0-9a-f]{12}$/);
  });

  it('gives each project directory a file of its own', async () => {
    const one = await open();
    await one.write((db) =>
      db.run(
        sql`INSERT INTO docs (prefix, key, hash, title, card_type, state, category) VALUES ('p', 'k', '', '', '', '', '')`,
      ),
    );
    const other = await openCacheDb({ root: join(ROOT, 'other'), folder: dir });
    opened.push(other);
    expect(other.location).toBe(cacheFile(dir, join(ROOT, 'other')));
    expect(other.location).not.toBe(one.location);
    expect(
      await other.read((db) => db.all(sql`SELECT prefix FROM docs`)),
    ).toEqual([]);
  });

  it('leaves the files of other versions alone', async () => {
    const other = join(dir, 'cache-0123456789ab.sqlite');
    writeFileSync(other, 'another version');
    const before = readFileSync(other);
    await open();
    expect(readFileSync(other).equals(before)).toBe(true);
  });

  it('keeps the cache in memory, and the file as it was, when the file is damaged or not ours', async () => {
    writeFileSync(
      file,
      'not a database, but long enough to be read as one'.repeat(100),
    );
    const damaged = readFileSync(file);
    const first = await open();
    expect(first.location).toBe(':memory:');
    await first.close();
    expect(readFileSync(file).equals(damaged)).toBe(true);

    rmSync(file);
    inFile((database) => database.exec('PRAGMA user_version = 7'));
    expect((await open()).location).toBe(':memory:');
    expect(tables()).toEqual([]);
  });

  it('rolls the tables and user_version back together when creating them fails', async () => {
    // A table in the way of the schema's own: creating fails part way.
    inFile((database) => database.exec('CREATE TABLE docs (a)'));
    expect((await open()).location).toBe(':memory:');
    expect(tables()).toEqual(['docs']);
    expect(
      inFile((database) => database.prepare('PRAGMA user_version').get()),
    ).toEqual({ user_version: 0 });
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a database file that is a symbolic link',
    async () => {
      const target = join(dir, 'elsewhere.sqlite');
      writeFileSync(target, '');
      symlinkSync(target, file);
      expect((await open()).location).toBe(':memory:');
      expect(readFileSync(target).length).toBe(0);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'keeps the cache in memory when others may write to the folder',
    async () => {
      const shared = join(dir, 'shared');
      mkdirSync(shared);
      chmodSync(shared, 0o777);
      const cache = await openCacheDb({ root: ROOT, folder: shared });
      opened.push(cache);
      expect(cache.location).toBe(':memory:');
      expect(existsSync(cacheFile(shared, ROOT))).toBe(false);
    },
  );

  it('keeps the cache in memory when the folder cannot be made', async () => {
    writeFileSync(join(dir, 'taken'), '');
    const cache = await openCacheDb({
      root: ROOT,
      folder: join(dir, 'taken', 'cache'),
    });
    opened.push(cache);
    expect(cache.location).toBe(':memory:');
    await cache.write((db) =>
      db.run(
        sql`INSERT INTO docs (prefix, key, hash, title, card_type, state, category) VALUES ('p', 'k', '', '', '', '', '')`,
      ),
    );
  });

  it.skipIf(process.platform === 'win32')(
    'makes the folder and the files readable by the user only',
    async () => {
      const nested = cacheFile(join(dir, 'new'), ROOT);
      const cache = await openCacheDb({ root: ROOT, folder: join(dir, 'new') });
      opened.push(cache);
      await cache.write((db) =>
        db.run(
          sql`INSERT INTO docs (prefix, key, hash, title, card_type, state, category) VALUES ('p', 'k', '', '', '', '', '')`,
        ),
      );
      const mode = (path: string) => statSync(path).mode & 0o777;
      expect(mode(join(dir, 'new'))).toBe(0o700);
      expect(mode(nested)).toBe(0o600);
      expect(mode(`${nested}-wal`)).toBe(0o600);
    },
  );

  it('writes nothing to stderr, the experimental SQLite warning included', async () => {
    const result = await openInProcess(dir);
    expect(result.location).toBe(file);
    expect(result.stderr).toBe('');
  }, 30_000);
});
