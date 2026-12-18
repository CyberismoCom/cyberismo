// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchBackend } from '@cyberismo/model';

import { PERMIT_ALL } from '../../../src/api/authorization.js';
import { localFolder } from '../../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../../src/api/directory/project-directory.js';
import { openCacheDb } from '../../../src/infra/cache-db.js';
import {
  sqliteRenderStores,
  type RenderStoreFactory,
} from '../../../src/infra/render/render-store.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { SYSTEM_ACTOR } from '../../../src/infra/tx/tx-record.js';
import { resourceName } from '../../../src/shared/utils/resource-utils.js';
import { buildProject } from '../../helpers/project-builder.js';

let root: string;
let keys: string[];
let backend: SearchBackend;
let renders: RenderStoreFactory;
// When set, the backend's upsert fails.
let failUpserts: boolean;
// Called as an upsert starts, once.
let beforeUpsert: (() => void) | undefined;
// While set, upserts wait for it.
let gate: Promise<void> | undefined;
// How many upserts the backend was asked for.
let upserts: number;
const directories: ProjectDirectory[] = [];

// The backend, with upserts that fail while failUpserts is set.
const flaky = (real: SearchBackend): SearchBackend => ({
  upsert: (documents) => {
    upserts++;
    const hook = beforeUpsert;
    beforeUpsert = undefined;
    hook?.();
    if (failUpserts) return Promise.reject(new Error('disk full'));
    return (gate ?? Promise.resolve()).then(() => real.upsert(documents));
  },
  remove: (ids) => real.remove(ids),
  reconcile: (projects) => real.reconcile(projects),
  knownHashes: (project) => real.knownHashes(project),
  search: (query) => real.search(query),
});

const open = async () => {
  const { directory } = await localFolder(root, {
    search: flaky(backend),
    renders,
  });
  directories.push(directory);
  return directory;
};

const keysFor = async (directory: ProjectDirectory, text: string) =>
  (await directory.search.query({ text }, () => PERMIT_ALL)).hits
    .map((hit) => hit.key)
    .sort();

const indexed = async (project: string) =>
  [...(await backend.knownHashes(project)).keys()].sort();

beforeEach(async () => {
  failUpserts = false;
  beforeUpsert = undefined;
  gate = undefined;
  upserts = 0;
  root = await mkdtemp(join(tmpdir(), 'cyberismo-indexer-'));
  const built = await buildProject({
    prefix: 'idx',
    fieldTypes: [{ name: 'note', dataType: 'shortText' }],
    cardTypes: [
      {
        name: 'page',
        customFields: [{ name: 'note' }],
        alwaysVisibleFields: ['note'],
      },
    ],
    cards: [
      {
        title: 'First',
        content: 'alpha',
        fields: { 'idx/fieldTypes/note': 'zebra' },
      },
      { title: 'Second', content: 'beta' },
    ],
    templates: [{ name: 't', cards: [{ title: 'Template card' }] }],
  });
  await rename(built.path, join(root, 'idx'));
  keys = built.keys;
  const cache = await openCacheDb({ memory: true });
  backend = sqliteSearchBackend(cache);
  renders = sqliteRenderStores(cache);
});

afterEach(async () => {
  for (const directory of directories.splice(0)) await directory.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('indexing writes', () => {
  it('finds an edit, a new card and a removal once the write returns', async () => {
    const directory = await open();
    expect(await keysFor(directory, 'alpha')).toEqual([keys[0]]);
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);

    await ws.cards.edit(keys[0], 'gamma');
    expect(await indexed('idx')).toEqual([...keys].sort());
    expect(await keysFor(directory, 'gamma')).toEqual([keys[0]]);
    expect(await keysFor(directory, 'alpha')).toEqual([]);

    const [created] = await ws.cards.create('idx/templates/t');
    expect(await keysFor(directory, 'template')).toEqual([created.key]);

    await ws.cards.remove(keys[1]);
    expect(await indexed('idx')).toEqual([keys[0], created.key].sort());
  });

  it('keeps the order of two writes to one card while the first is being indexed', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const first = new Promise<void>((resolve) => (beforeUpsert = resolve));
    const writes = [ws.cards.edit(keys[0], 'gamma')];
    await first;
    writes.push(ws.cards.edit(keys[0], 'delta'));
    release();
    await Promise.all(writes);
    expect(await keysFor(directory, 'gamma')).toEqual([]);
    expect(await keysFor(directory, 'delta')).toEqual([keys[0]]);
  });

  it('does not let a save return before its card is indexed', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    let returned = false;
    const save = ws.cards.edit(keys[0], 'gamma').then(() => {
      returned = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(returned).toBe(false);
    release();
    await save;
    expect(await keysFor(directory, 'gamma')).toEqual([keys[0]]);
  });

  it('indexes a moved card', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    const before = upserts;
    await ws.cards.move(keys[1], keys[0]);
    expect(upserts).toBeGreaterThan(before);
    expect(await keysFor(directory, 'beta')).toEqual([keys[1]]);
  });

  it('stops indexing writes once closed', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    await directory.close();
    const before = upserts;
    await ws.cards.edit(keys[0], 'gamma');
    expect(upserts).toBe(before);
  });

  it('reaches the index with a resource change that touches no card file', async () => {
    const directory = await open();
    expect(await keysFor(directory, 'zebra')).toEqual([keys[0]]);
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    await ws.changes.apply({
      kind: 'edit',
      target: resourceName('idx/cardTypes/page'),
      updateKey: { key: 'alwaysVisibleFields' },
      operation: { name: 'remove', target: 'idx/fieldTypes/note' },
    } as never);
    expect(await keysFor(directory, 'zebra')).toEqual([]);
  });

  it('keeps a write made while the project catches up', async () => {
    const directory = await open();
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    // The catch-up has read the cards and is writing them when the edit
    // is made.
    let edited: Promise<void> | undefined;
    beforeUpsert = () => {
      edited = ws.cards.edit(keys[0], 'gamma');
    };
    await keysFor(directory, 'alpha');
    await edited;
    expect(await keysFor(directory, 'gamma')).toEqual([keys[0]]);
    expect(await keysFor(directory, 'alpha')).toEqual([]);
  });

  it('catches the project up on a change that is not to cards', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    await ws.changes.apply({
      kind: 'rename',
      target: resourceName('idx/cardTypes/page'),
      newIdentifier: 'sheet',
    });
    const { hits } = await directory.search.query(
      {
        text: 'alpha',
        filters: [{ on: 'cardType', anyOf: ['idx/cardTypes/sheet'] }],
      },
      () => PERMIT_ALL,
    );
    expect(hits.map((hit) => hit.key)).toEqual([keys[0]]);
  });

  it('follows a reopened project', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    await directory.replace('idx');
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    await ws.cards.edit(keys[0], 'gamma');
    expect(await keysFor(directory, 'gamma')).toEqual([keys[0]]);
  });

  it('moves the rows of a renamed project under its new prefix', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    await directory.rename('idx', 'nidx', SYSTEM_ACTOR, PERMIT_ALL);
    // The rename's catch-up runs in the background; a search waits for it.
    await keysFor(directory, 'alpha');
    expect(await indexed('idx')).toEqual([]);
    expect(await indexed('nidx')).toHaveLength(keys.length);
    const { hits } = await directory.search.query(
      { text: 'alpha' },
      () => PERMIT_ALL,
    );
    expect(hits.map((hit) => hit.project)).toEqual(['nidx']);
  });

  it('keeps the save and the previous row when indexing fails, and retries with the next write', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);

    failUpserts = true;
    await ws.cards.edit(keys[0], 'gamma');
    expect(await ws.cards.details(keys[0])).toMatchObject({
      content: 'gamma',
    });
    expect(await keysFor(directory, 'alpha')).toEqual([keys[0]]);

    failUpserts = false;
    await ws.cards.edit(keys[1], 'delta');
    expect(await keysFor(directory, 'gamma')).toEqual([keys[0]]);
    expect(await keysFor(directory, 'delta')).toEqual([keys[1]]);
  });

  it('retries a failed write at the next start', async () => {
    const directory = await open();
    await keysFor(directory, 'alpha');
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    failUpserts = true;
    await ws.cards.edit(keys[0], 'gamma');
    await directory.close();

    failUpserts = false;
    expect(await keysFor(await open(), 'gamma')).toEqual([keys[0]]);
  });
});

describe('catching up in the background', () => {
  it('answers stale from what is indexed while a project catches up, and fresh after', async () => {
    const directory = await open();
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    directory.search.catchUpInBackground();
    const search = () =>
      directory.search.query({ text: 'alpha' }, () => PERMIT_ALL);
    expect(await search()).toEqual({ hits: [], total: 0, stale: true });
    release();
    await directory.search.idle();
    expect((await search()).stale).toBe(false);
    expect((await search()).hits.map((hit) => hit.key)).toEqual([keys[0]]);
  });

  it('lets a save made during the catch-up return before it ends, and indexes the save after it', async () => {
    const directory = await open();
    const ws = await directory.open('idx', SYSTEM_ACTOR, PERMIT_ALL);
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    // The catch-up has read the old card when it starts writing.
    const writing = new Promise<void>((resolve) => (beforeUpsert = resolve));
    directory.search.catchUpInBackground();
    await writing;
    await ws.cards.edit(keys[0], 'gamma');
    release();
    await directory.search.idle();
    expect(
      await directory.search.query({ text: 'gamma' }, () => PERMIT_ALL),
    ).toMatchObject({ stale: false, hits: [{ key: keys[0] }] });
    expect(await keysFor(directory, 'alpha')).toEqual([]);
  });

  it('does not start another scan for a search made while a catch-up runs', async () => {
    const directory = await open();
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const scans = vi.spyOn(backend, 'knownHashes');
    const writing = new Promise<void>((resolve) => (beforeUpsert = resolve));
    directory.search.catchUpInBackground();
    await writing;
    expect(
      await directory.search.query({ text: 'alpha' }, () => PERMIT_ALL),
    ).toMatchObject({ stale: true });
    release();
    await directory.search.idle();
    expect(
      (await directory.search.query({ text: 'alpha' }, () => PERMIT_ALL))
        .stale,
    ).toBe(false);
    expect(scans).toHaveBeenCalledTimes(1);
  });
});
