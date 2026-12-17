// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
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

  it('ends migrated when several processes open one new file at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => openInProcess(file)),
    );
    expect(results.map((result) => result.location)).toEqual(
      Array(4).fill(file),
    );
    expect(
      inFile((database) =>
        database.prepare('SELECT name FROM migrations').all(),
      ),
    ).toEqual(MIGRATIONS.map(({ name }) => ({ name })));
  }, 30_000);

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
