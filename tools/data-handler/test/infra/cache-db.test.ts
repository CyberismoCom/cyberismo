// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import {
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
  cacheVersion,
  CACHE_VERSION,
  openCacheDb,
} from '../../src/infra/cache-db.js';

// The project directory the tests' cache belongs to.
const ROOT = resolve('/work/directory');

// Other processes run the built module, as the CLI and the app do.
const CACHE_DB = pathToFileURL(
  resolve(import.meta.dirname, '../../dist/infra/cache-db.js'),
).href;

// Opens the cache database in `folder` in a new Node process; resolves
// with where it opened, what the process wrote to stderr and how long the
// open took.
function openInProcess(folder: string) {
  const script = `
    const { openCacheDb } = await import(${JSON.stringify(CACHE_DB)});
    const started = performance.now();
    const cache = await openCacheDb({ root: ${JSON.stringify(ROOT)}, folder: ${JSON.stringify(folder)} });
    const ms = performance.now() - started;
    await cache.close();
    console.log(JSON.stringify({ location: cache.location, ms }));`;
  return new Promise<{ location: string; ms: number; stderr: string }>(
    (resolve, reject) =>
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

  it('names the file by a version that changes with the schema or the index version', () => {
    expect(file).toMatch(
      new RegExp(`cache-${CACHE_VERSION}-[0-9a-f]{12}\\.sqlite$`),
    );
    expect(CACHE_VERSION).toMatch(/^[0-9a-f]{12}$/);
    expect(cacheVersion('a', 1)).toBe(cacheVersion('a', 1));
    expect(cacheVersion('b', 1)).not.toBe(cacheVersion('a', 1));
    expect(cacheVersion('a', 2)).not.toBe(cacheVersion('a', 1));
  });

  it('gives each project directory a file of its own', async () => {
    const one = await open();
    await one.write((db) =>
      db.run(sql`INSERT INTO projects (path, prefix) VALUES ('/p', 'p')`),
    );
    const other = await openCacheDb({ root: join(ROOT, 'other'), folder: dir });
    opened.push(other);
    expect(other.location).toBe(cacheFile(dir, join(ROOT, 'other')));
    expect(other.location).not.toBe(one.location);
    expect(
      await other.read((db) => db.all(sql`SELECT prefix FROM projects`)),
    ).toEqual([]);
  });

  it('creates the tables once when several processes open an empty folder at once', async () => {
    const results = await Promise.all([1, 2, 3].map(() => openInProcess(dir)));
    expect(results.map((result) => result.location)).toEqual([
      file,
      file,
      file,
    ]);
    expect(
      inFile((database) => database.prepare('PRAGMA user_version').get()),
    ).toEqual({ user_version: 1 });
    expect(tables()).toEqual(
      expect.arrayContaining([
        'projects',
        'docs',
        'labels',
        'field_values',
        'fts',
      ]),
    );
  }, 30_000);

  it('leaves the files of other versions alone while they are fresh', async () => {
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
    'shares one connection for a folder however it is named',
    async () => {
      const link = join(dir, 'link');
      symlinkSync(dir, link);
      const first = await open();
      const second = await openCacheDb({ root: ROOT, folder: link });
      opened.push(second);
      expect(second.location).toBe(file);
      // Two connections would make the second write wait for the first
      // one's lock, synchronously, for the 5 s busy_timeout.
      const started = performance.now();
      await Promise.all([
        first.write(async (db) => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          await db.run(
            sql`INSERT INTO projects (path, prefix) VALUES ('/1', 'first')`,
          );
        }),
        second.write((db) =>
          db.run(
            sql`INSERT INTO projects (path, prefix) VALUES ('/2', 'second')`,
          ),
        ),
      ]);
      expect(performance.now() - started).toBeLessThan(2_500);
    },
  );

  it('keeps a connection opened while its last handle closes', async () => {
    const first = await openCacheDb({ root: ROOT, folder: dir });
    // The open starts first and finds the connection; the last close then
    // runs before the open has finished.
    const reopened = openCacheDb({ root: ROOT, folder: dir });
    await first.close();
    const second = await reopened;
    opened.push(second);
    await second.write((db) =>
      db.run(sql`INSERT INTO projects (path, prefix) VALUES ('/p', 'p')`),
    );
    expect(second.location).toBe(file);
  });

  it('keeps the cache in memory when the folder cannot be made', async () => {
    writeFileSync(join(dir, 'taken'), '');
    const cache = await openCacheDb({
      root: ROOT,
      folder: join(dir, 'taken', 'cache'),
    });
    opened.push(cache);
    expect(cache.location).toBe(':memory:');
    await cache.write((db) =>
      db.run(sql`INSERT INTO projects (path, prefix) VALUES ('/p', 'p')`),
    );
  });

  it('opens the file when another process holds it locked for a moment while it switches to WAL', async () => {
    // A new file in rollback-journal mode, locked exclusively: the switch
    // to WAL cannot take its lock until the lock is released.
    const holder = new DatabaseSync(file);
    holder.exec(
      'CREATE TABLE held (a); BEGIN EXCLUSIVE; INSERT INTO held VALUES (1);',
    );
    const release = setTimeout(() => {
      holder.exec('COMMIT');
      holder.close();
    }, 300);
    try {
      const result = await openInProcess(dir);
      expect(result.location).toBe(file);
    } finally {
      clearTimeout(release);
      if (holder.isOpen) {
        holder.exec('COMMIT');
        holder.close();
      }
    }
    expect(tables()).toContain('docs');
  }, 30_000);

  it('opens the file, without the prune, when the prune fails', async () => {
    await (await open()).close();
    inFile((database) =>
      database.exec(`
        INSERT INTO projects (path, prefix) VALUES ('${join(dir, 'gone')}', 'gone');
        CREATE TRIGGER keep BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'kept'); END;`),
    );
    const cache = await open();
    expect(cache.location).toBe(file);
    expect(
      inFile((database) =>
        database.prepare('SELECT prefix FROM projects').all(),
      ),
    ).toEqual([{ prefix: 'gone' }]);
  });

  it('shares one connection between handles on one file, so one never waits for the other', async () => {
    const first = await open();
    const second = await open();
    const started = performance.now();
    await Promise.all([
      first.write(async (db) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        await db.run(
          sql`INSERT INTO projects (path, prefix) VALUES ('/1', 'first')`,
        );
      }),
      second.write((db) =>
        db.run(
          sql`INSERT INTO projects (path, prefix) VALUES ('/2', 'second')`,
        ),
      ),
    ]);
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(
      inFile((database) =>
        database.prepare('SELECT prefix FROM projects ORDER BY prefix').all(),
      ),
    ).toEqual([{ prefix: 'first' }, { prefix: 'second' }]);
    // Closing one handle leaves the other working.
    await first.close();
    await second.read((db) => db.run(sql`SELECT 1`));
  });

  it.skipIf(process.platform === 'win32')(
    'makes the folder and the files readable by the user only',
    async () => {
      const nested = cacheFile(join(dir, 'new'), ROOT);
      const cache = await openCacheDb({ root: ROOT, folder: join(dir, 'new') });
      opened.push(cache);
      await cache.write((db) =>
        db.run(sql`INSERT INTO projects (path, prefix) VALUES ('/p', 'p')`),
      );
      const mode = (path: string) => statSync(path).mode & 0o777;
      expect(mode(join(dir, 'new'))).toBe(0o700);
      expect(mode(nested)).toBe(0o600);
      expect(mode(`${nested}-wal`)).toBe(0o600);
    },
  );

  it('opens a file that has its tables without waiting for another process that is writing', async () => {
    await (await open()).close();
    const writer = new DatabaseSync(file);
    try {
      writer.exec(
        "BEGIN IMMEDIATE; INSERT INTO projects (path, prefix) VALUES ('/w', 'w');",
      );
      const result = await openInProcess(dir);
      expect(result.location).toBe(file);
      // busy_timeout is 5 s; a process that waited for the lock takes that long.
      expect(result.ms).toBeLessThan(2_500);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
  }, 30_000);

  it('writes nothing to stderr, the experimental SQLite warning included', async () => {
    const result = await openInProcess(dir);
    expect(result.location).toBe(file);
    expect(result.stderr).toBe('');
  }, 30_000);
});
