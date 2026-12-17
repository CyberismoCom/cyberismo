// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type CacheDatabase,
  type Migration,
  openCacheDb,
} from '../../src/infra/cache-db.js';
import { MIGRATIONS } from '../../src/infra/cache-db/migrations.gen.js';

// Other processes run the built module, as the CLI and the app do.
const CACHE_DB = pathToFileURL(
  resolve(import.meta.dirname, '../../dist/infra/cache-db.js'),
).href;

// Opens the cache database at `location` in a new Node process; resolves
// with where it opened, what the process wrote to stderr and how long the
// open took.
function openInProcess(location: string) {
  const script = `
    const { openCacheDb } = await import(${JSON.stringify(CACHE_DB)});
    const started = performance.now();
    const cache = await openCacheDb({ location: ${JSON.stringify(location)} });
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
    file = join(dir, 'cache.sqlite');
  });

  afterEach(async () => {
    for (const cache of opened.splice(0)) await cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(migrations?: Migration[]) {
    const cache = await openCacheDb({ location: file, migrations });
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

  it('applies each migration once, matched by name', async () => {
    const first = { name: '0000_first', sql: ['CREATE TABLE one (a)'] };
    await (await open([first])).close();
    // The same name with other SQL is not applied again; a new name is.
    await open([
      { name: '0000_first', sql: ['CREATE TABLE changed (a)'] },
      { name: '0001_second', sql: ['CREATE TABLE two (a)'] },
    ]);
    expect(tables()).toEqual(['migrations', 'one', 'two']);
    expect(
      inFile((database) =>
        database.prepare('SELECT name FROM migrations ORDER BY name').all(),
      ),
    ).toEqual([{ name: '0000_first' }, { name: '0001_second' }]);
  });

  it('keeps the cache in memory, and the file untouched, when a newer build has migrated the file', async () => {
    const newer = await open([
      ...MIGRATIONS,
      { name: '9999_newer', sql: ['CREATE TABLE newer (a)'] },
    ]);
    await newer.close();
    const before = readFileSync(file);

    const cache = await open();
    expect(cache.location).toBe(':memory:');
    await cache.close();
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(tables()).toContain('newer');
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
      const result = await openInProcess(file);
      expect(result.location).toBe(file);
    } finally {
      clearTimeout(release);
      if (holder.isOpen) {
        holder.exec('COMMIT');
        holder.close();
      }
    }
    expect(tables()).toContain('migrations');
  }, 30_000);

  it('keeps the cache in memory, and the file as it was, when a migration fails on the file', async () => {
    inFile((database) => database.exec('CREATE TABLE clash (a)'));
    const cache = await open([
      {
        name: '0000_fails',
        sql: ['CREATE TABLE created (a)', 'CREATE TABLE clash (a)'],
      },
    ]);
    expect(cache.location).toBe(':memory:');
    expect(tables()).toEqual(['clash']);
  });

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
        await db.run(sql`INSERT INTO meta (name, version) VALUES ('first', 1)`);
      }),
      second.write((db) =>
        db.run(sql`INSERT INTO meta (name, version) VALUES ('second', 1)`),
      ),
    ]);
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(
      inFile((database) =>
        database.prepare('SELECT name FROM meta ORDER BY name').all(),
      ),
    ).toEqual([{ name: 'first' }, { name: 'second' }]);
    // Closing one handle leaves the other working.
    await first.close();
    await second.read((db) => db.run(sql`SELECT 1`));
  });

  it.skipIf(process.platform === 'win32')(
    'makes the folder and the files readable by the user only',
    async () => {
      const nested = join(dir, 'new', 'cache.sqlite');
      const cache = await openCacheDb({ location: nested });
      opened.push(cache);
      await cache.write((db) =>
        db.run(sql`INSERT INTO meta (name, version) VALUES ('x', 1)`),
      );
      const mode = (path: string) => statSync(path).mode & 0o777;
      expect(mode(join(dir, 'new'))).toBe(0o700);
      expect(mode(nested)).toBe(0o600);
      expect(mode(`${nested}-wal`)).toBe(0o600);
    },
  );

  it('opens without waiting for another process that is writing, when there is nothing to migrate', async () => {
    await (await open()).close();
    const writer = new DatabaseSync(file);
    try {
      writer.exec(
        "BEGIN IMMEDIATE; INSERT INTO meta (name, version) VALUES ('writing', 1);",
      );
      const result = await openInProcess(file);
      expect(result.location).toBe(file);
      // busy_timeout is 5 s; a process that waited for the lock takes that long.
      expect(result.ms).toBeLessThan(2_500);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
  }, 30_000);

  it('writes nothing to stderr, the experimental SQLite warning included', async () => {
    const result = await openInProcess(file);
    expect(result.location).toBe(file);
    expect(result.stderr).toBe('');
  }, 30_000);
});
