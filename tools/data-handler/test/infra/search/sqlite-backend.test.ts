// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  SearchBackend,
  SearchDocument,
  SearchFilter,
} from '@cyberismo/model';

import {
  type CacheDatabase,
  cacheFile,
  openCacheDb,
} from '../../../src/infra/cache-db.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { doc, field, query } from '../../search-contract/fixtures.js';

// The project directory the tests' cache belongs to.
const ROOT = resolve('/work/directory');

describe('SQLite search backend', () => {
  let dir: string;
  let folder: string;
  let file: string;
  const opened: CacheDatabase[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'search-backend-'));
    folder = join(dir, 'cache');
    file = cacheFile(folder, ROOT);
  });

  afterEach(async () => {
    for (const cache of opened.splice(0)) await cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // A project folder that exists, so the start-up prune keeps its rows.
  function project(name: string) {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  }

  // Opens the backend over the file in `folder`, or in memory.
  async function open(
    paths: Record<string, string>,
    where: string | 'memory' = folder,
  ) {
    const cache = await openCacheDb(
      where === 'memory' ? { memory: true } : { root: ROOT, folder: where },
    );
    opened.push(cache);
    const backend = sqliteSearchBackend(
      cache,
      () => new Map(Object.entries(paths)),
    );
    return { cache, backend };
  }

  const keys = async (backend: SearchBackend, text: string) =>
    (await backend.search(query(text))).hits.map(
      (hit) => `${hit.project}/${hit.key}`,
    );

  // Reads the file directly, as another tool would.
  function inFile<T>(read: (database: DatabaseSync) => T): T {
    const database = new DatabaseSync(file);
    try {
      return read(database);
    } finally {
      database.close();
    }
  }

  it('rebuilds a deleted file', async () => {
    const paths = { alpha: project('alpha') };
    const first = await open(paths);
    await first.backend.upsert([doc('alpha', 'alpha_1', { content: 'kept' })]);
    await first.cache.close();
    rmSync(join(dir, 'cache'), { recursive: true });

    const second = await open(paths);
    expect(second.cache.location).toBe(file);
    expect((await second.backend.knownHashes('alpha')).size).toBe(0);
    await second.backend.upsert([doc('alpha', 'alpha_1', { content: 'kept' })]);
    expect(await keys(second.backend, 'kept')).toEqual(['alpha/alpha_1']);
  });

  it('shares the file between two handles in WAL mode', async () => {
    const paths = { alpha: project('alpha') };
    const writer = await open(paths);
    const reader = await open(paths);
    await writer.backend.upsert([doc('alpha', 'alpha_1', { content: 'seen' })]);
    expect(await keys(reader.backend, 'seen')).toEqual(['alpha/alpha_1']);
    expect(
      inFile((database) => database.prepare('PRAGMA journal_mode').get()),
    ).toEqual({ journal_mode: 'wal' });
  });

  it('prunes a project whose folder is gone at start, with its words', async () => {
    const paths = { alpha: project('alpha'), beta: project('beta') };
    const first = await open(paths);
    await first.backend.upsert([
      doc('alpha', 'alpha_1', { content: 'word' }),
      doc('beta', 'beta_1', { content: 'word' }),
    ]);
    await first.cache.close();
    rmSync(paths.alpha, { recursive: true });

    await open(paths);
    expect(
      inFile((database) => ({
        projects: database.prepare('SELECT path FROM projects').all(),
        docs: database.prepare('SELECT key FROM docs').all(),
        words: database.prepare('SELECT rowid FROM fts').all().length,
      })),
    ).toEqual({
      projects: [{ path: paths.beta }],
      docs: [{ key: 'beta_1' }],
      words: 1,
    });
  });

  it('keeps the rows of two folders holding the same project prefix apart', async () => {
    const one = await open({ alpha: project('one/alpha') });
    const two = await open({ alpha: project('two/alpha') });
    const document = (key: string, content: string) =>
      doc('alpha', key, { content });
    await one.backend.upsert([document('alpha_1', 'first clone')]);
    await two.backend.upsert([
      document('alpha_1', 'second clone'),
      document('alpha_2', 'second clone'),
    ]);

    expect(await keys(one.backend, 'clone')).toEqual(['alpha/alpha_1']);
    expect(await keys(one.backend, 'second')).toEqual([]);
    expect([...(await one.backend.knownHashes('alpha')).keys()]).toEqual([
      'alpha_1',
    ]);
    expect((await two.backend.knownHashes('alpha')).size).toBe(2);

    await two.backend.removeProject('alpha');
    expect(await keys(one.backend, 'clone')).toEqual(['alpha/alpha_1']);
    await two.backend.upsert([document('alpha_2', 'second clone')]);
    await one.backend.reconcile([]);
    expect(await keys(one.backend, 'clone')).toEqual([]);
    expect(await keys(two.backend, 'clone')).toEqual(['alpha/alpha_2']);
  });

  it('keeps a removal in one folder from touching the same key in another', async () => {
    const one = await open({ alpha: project('one/alpha') });
    const two = await open({ alpha: project('two/alpha') });
    await one.backend.upsert([doc('alpha', 'alpha_1', { content: 'shared' })]);
    await two.backend.upsert([doc('alpha', 'alpha_1', { content: 'shared' })]);
    await one.backend.remove([{ project: 'alpha', key: 'alpha_1' }]);
    expect(await keys(one.backend, 'shared')).toEqual([]);
    expect(await keys(two.backend, 'shared')).toEqual(['alpha/alpha_1']);
  });

  it('never shows the rows of an earlier prefix at a path, nor of another path with that prefix', async () => {
    const first = project('first');
    const second = project('second');
    const paths = new Map([['alpha', first]]);
    const cache = await openCacheDb({ root: ROOT, folder });
    opened.push(cache);
    const backend = sqliteSearchBackend(cache, () => paths);
    await backend.upsert([doc('alpha', 'alpha_1', { content: 'old words' })]);
    // alpha is renamed to beta at the same path; another clone takes alpha.
    paths.clear();
    paths.set('beta', first).set('alpha', second);
    await backend.upsert([
      doc('beta', 'beta_1', { content: 'new words' }),
      doc('alpha', 'alpha_2', { content: 'clone words' }),
    ]);
    const found = async (project: string) =>
      (await backend.search(query('words', { projects: [project] }))).hits.map(
        (hit) => `${hit.project}/${hit.key}`,
      );
    expect(await found('beta')).toEqual(['beta/beta_1']);
    expect(await found('alpha')).toEqual(['alpha/alpha_2']);
    expect([...(await backend.knownHashes('alpha')).keys()]).toEqual([
      'alpha_2',
    ]);
    await backend.reconcile(['alpha', 'beta']);
    expect(
      inFile((database) =>
        database.prepare('SELECT prefix, key FROM docs ORDER BY key').all(),
      ),
    ).toEqual([
      { prefix: 'alpha', key: 'alpha_2' },
      { prefix: 'beta', key: 'beta_1' },
    ]);
  });

  it('drops the rows of a project that left the directory at reconcile', async () => {
    const paths = new Map([
      ['alpha', project('alpha')],
      ['beta', project('beta')],
    ]);
    const cache = await openCacheDb({ root: ROOT, folder });
    opened.push(cache);
    const backend = sqliteSearchBackend(cache, () => paths);
    await backend.upsert([
      doc('alpha', 'alpha_1', { content: 'word' }),
      doc('beta', 'beta_1', { content: 'word' }),
    ]);
    paths.delete('beta');
    await backend.reconcile(['alpha']);
    expect(
      inFile((database) => ({
        projects: database.prepare('SELECT prefix FROM projects').all(),
        docs: database.prepare('SELECT key FROM docs').all(),
        words: database.prepare('SELECT rowid FROM fts').all().length,
      })),
    ).toEqual({
      projects: [{ prefix: 'alpha' }],
      docs: [{ key: 'alpha_1' }],
      words: 1,
    });
  });

  it('stores a list field with more values than SQLite takes parameters', async () => {
    const { backend } = await open({ alpha: project('alpha') }, 'memory');
    const values = Array.from({ length: 7_000 }, (_, i) => `v${i}`);
    await backend.upsert([
      doc('alpha', 'alpha_1', {
        labels: values,
        fields: [field('alpha/fieldTypes/tags', 'list', values, 'tags')],
      }),
    ]);
    const filtered = async (filter: SearchFilter) =>
      (await backend.search(query('', { filters: [filter] }))).hits.map(
        (hit) => hit.key,
      );
    expect(
      await filtered({
        on: 'field',
        name: 'alpha/fieldTypes/tags',
        dataType: 'list',
        anyOf: ['v6999'],
      }),
    ).toEqual(['alpha_1']);
    expect(await filtered({ on: 'labels', anyOf: ['v6999'] })).toEqual([
      'alpha_1',
    ]);
  });

  it('keeps every write and the connection working when writes and searches overlap and one fails', async () => {
    const { backend } = await open({ alpha: project('alpha') });
    const failing = {
      ...doc('alpha', 'alpha_9'),
      title: null as unknown as string,
    };
    const results = await Promise.allSettled([
      backend.upsert([doc('alpha', 'alpha_1', { content: 'overlap' })]),
      backend.search(query('overlap')),
      backend.upsert([failing]),
      backend.upsert([doc('alpha', 'alpha_2', { content: 'overlap' })]),
      backend.search(query('overlap')),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
    expect(await keys(backend, 'overlap')).toEqual([
      'alpha/alpha_1',
      'alpha/alpha_2',
    ]);
    await backend.upsert([doc('alpha', 'alpha_3', { content: 'overlap' })]);
    expect((await backend.knownHashes('alpha')).size).toBe(3);
  });

  it('keeps the cache in memory without a writable folder, and leaves the file alone', async () => {
    writeFileSync(join(dir, 'not-a-folder'), '');
    const { cache, backend } = await open(
      { alpha: project('alpha') },
      join(dir, 'not-a-folder', 'cache'),
    );
    expect(cache.location).toBe(':memory:');
    await backend.upsert([doc('alpha', 'alpha_1', { content: 'memory' })]);
    expect(await keys(backend, 'memory')).toEqual(['alpha/alpha_1']);
  });

  // An FTS5 table whose deletes do not take a row's words out exactly (a
  // contentless_delete table before SQLite 3.54) lets the bm25 statistics
  // drift with every edit, and multi-word rankings change.
  it('ranks the same after every card is edited several times as after a fresh build', async () => {
    const documents = corpus(200);
    const paths = { alpha: '/projects/alpha' };
    const edited = await open(paths, 'memory');
    await edited.backend.upsert(documents);
    for (let round = 0; round < 3; round++) {
      // Each round changes every card, then puts it back.
      await edited.backend.upsert(
        documents.map((document) => ({
          ...document,
          content: `${document.content} ${document.title} edit${round}`,
          hash: `${document.hash}-${round}`,
        })),
      );
      await edited.backend.upsert(documents);
    }
    const fresh = await open(paths, 'memory');
    await fresh.backend.upsert(documents);

    const queries = queriesOf(documents);
    expect(queries.length).toBeGreaterThan(20);
    for (const text of queries) {
      const want = await fresh.backend.search(query(text, { limit: 10 }));
      const got = await edited.backend.search(query(text, { limit: 10 }));
      expect(got.total, text).toBe(want.total);
      expect(
        got.hits.map((hit) => hit.key),
        text,
      ).toEqual(want.hits.map((hit) => hit.key));
      got.hits.forEach((hit, i) =>
        expect(hit.score, text).toBeCloseTo(want.hits[i].score, 9),
      );
    }
  }, 30_000);
});

// A seeded random corpus over a small vocabulary, so words recur unevenly.
const VOCABULARY = (
  'risk control asset threat review audit owner policy access backup ' +
  'incident response network server patch vendor contract training ' +
  'encryption password firewall logging monitor change release plan ' +
  'budget report meeting decision process document'
).split(' ');

function corpus(size: number): SearchDocument[] {
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  // Skewed: early words are much more common.
  const word = () => VOCABULARY[Math.floor(random() ** 2 * VOCABULARY.length)];
  const text = (length: number) =>
    Array.from({ length }, () => word()).join(' ');
  return Array.from({ length: size }, (_, i) =>
    doc('alpha', `alpha_${i}`, {
      title: text(2 + Math.floor(random() * 4)),
      content: text(10 + Math.floor(random() * 60)),
    }),
  );
}

// Single words, and the pairs of them that occur together in some cards.
function queriesOf(documents: SearchDocument[]) {
  const singles = VOCABULARY.slice(0, 15);
  const pairs = singles.flatMap((a, i) =>
    singles
      .slice(i + 1, i + 3)
      .filter((b) =>
        documents.some(
          (document) =>
            document.content.includes(a) && document.content.includes(b),
        ),
      )
      .map((b) => `${a} ${b}`),
  );
  return [...singles, ...pairs];
}
