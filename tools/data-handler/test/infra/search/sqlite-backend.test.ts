// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

  // Opens the backend over the file in `where`, or in memory.
  async function open(where: string | 'memory' = folder) {
    const cache = await openCacheDb(
      where === 'memory' ? { memory: true } : { root: ROOT, folder: where },
    );
    opened.push(cache);
    return { cache, backend: sqliteSearchBackend(cache) };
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
    const first = await open();
    await first.backend.upsert([doc('alpha', 'alpha_1', { content: 'kept' })]);
    await first.cache.close();
    rmSync(folder, { recursive: true });

    const second = await open();
    expect(second.cache.location).toBe(file);
    expect((await second.backend.knownHashes('alpha')).size).toBe(0);
    await second.backend.upsert([doc('alpha', 'alpha_1', { content: 'kept' })]);
    expect(await keys(second.backend, 'kept')).toEqual(['alpha/alpha_1']);
  });

  it('removes a card by project and key', async () => {
    const { backend } = await open();
    await backend.upsert([
      doc('alpha', 'card', { content: 'word' }),
      doc('beta', 'card', { content: 'word' }),
    ]);
    await backend.remove([{ project: 'alpha', key: 'card' }]);
    expect(await keys(backend, 'word')).toEqual(['beta/card']);
  });

  it('drops the rows of the projects not kept at reconcile, with their words', async () => {
    const { backend } = await open();
    await backend.upsert([
      doc('alpha', 'alpha_1', {
        content: 'word',
        labels: ['l'],
        fields: [field('alpha/fieldTypes/f', 'shortText', 'x')],
      }),
      doc('beta', 'beta_1', {
        content: 'word',
        labels: ['l'],
        fields: [field('beta/fieldTypes/f', 'shortText', 'x')],
      }),
    ]);
    await backend.reconcile(['alpha']);
    expect(
      inFile((database) =>
        ['docs', 'fts', 'labels', 'field_values'].map(
          (table) =>
            (
              database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {
                n: number;
              }
            ).n,
        ),
      ),
    ).toEqual([1, 1, 1, 1]);
    expect((await backend.knownHashes('beta')).size).toBe(0);
  });

  it('stores a list field with more values than SQLite takes parameters', async () => {
    const { backend } = await open('memory');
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
    const { backend } = await open();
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

  it('keeps the fixed statements prepared, and prepares a search for each call', async () => {
    const { backend } = await open('memory');
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
      const prepared = () =>
        prepare.mock.calls.filter(([sql]) => /\bfts\b/.test(sql)).length;
      await backend.upsert([doc('alpha', 'alpha_1', { content: 'word' })]);
      const writes = prepared();
      await backend.upsert([doc('alpha', 'alpha_2', { content: 'word' })]);
      expect(prepared()).toBe(writes);
      await backend.search(query('word'));
      const once = prepared();
      await backend.search(query('word'));
      expect(prepared() - once).toBe(once - writes);
      expect(once).toBeGreaterThan(writes);
    } finally {
      prepare.mockRestore();
    }
  });

  it('keeps the cache in memory without a writable folder', async () => {
    writeFileSync(join(dir, 'not-a-folder'), '');
    const { cache, backend } = await open(join(dir, 'not-a-folder', 'cache'));
    expect(cache.location).toBe(':memory:');
    await backend.upsert([doc('alpha', 'alpha_1', { content: 'memory' })]);
    expect(await keys(backend, 'memory')).toEqual(['alpha/alpha_1']);
  });

  // An FTS5 table whose deletes do not take a row's words out exactly (a
  // contentless_delete table before SQLite 3.54) lets the bm25 statistics
  // drift with every edit, and multi-word rankings change.
  it('ranks the same after every card is edited several times as after a fresh build', async () => {
    const documents = CORPUS;
    const edited = await open('memory');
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
    const fresh = await open('memory');
    await fresh.backend.upsert(documents);

    for (const text of QUERIES) {
      const want = await fresh.backend.search(query(text, { limit: 20 }));
      const got = await edited.backend.search(query(text, { limit: 20 }));
      expect(got.total, text).toBe(want.total);
      expect(got.hits, text).toEqual(want.hits);
    }
  }, 30_000);
});

// A fixed corpus with uneven term frequencies: word w is in the content
// of every card whose number is a multiple of w + 1, as often as w + 1
// divides it, so the first words are in most cards and the last in few.
const VOCABULARY = (
  'risk control asset threat review audit owner policy access backup ' +
  'incident response network server patch vendor'
).split(' ');

const CORPUS: SearchDocument[] = Array.from({ length: 120 }, (_, i) => {
  const n = i + 1;
  const content = VOCABULARY.flatMap((word, w) =>
    n % (w + 1) === 0 ? Array(1 + (n % (w + 2))).fill(word) : [],
  ).join(' ');
  return doc('alpha', `alpha_${n}`, {
    title: `${VOCABULARY[n % VOCABULARY.length]} ${VOCABULARY[(n * 7) % VOCABULARY.length]}`,
    content,
  });
});

// Single words, and pairs of a common and a rare word.
const QUERIES = [
  ...VOCABULARY,
  ...VOCABULARY.slice(0, 4).flatMap((a, i) =>
    VOCABULARY.slice(8 + i, 10 + i).map((b) => `${a} ${b}`),
  ),
];
