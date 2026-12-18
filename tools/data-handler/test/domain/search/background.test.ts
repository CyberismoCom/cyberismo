// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchBackend } from '@cyberismo/model';

import { PERMIT_ALL } from '../../../src/api/authorization.js';
import { localFolder } from '../../../src/api/directory/local-folder.js';
import type { ProjectDirectory } from '../../../src/api/directory/project-directory.js';
import {
  capped,
  RENDERED_CAP,
  RENDERER_VERSION,
} from '../../../src/domain/search/background.js';
import { openCacheDb } from '../../../src/infra/cache-db.js';
import { clingoLogicBackend } from '../../../src/infra/logic/clingo-backend.js';
import { LogicUnavailableError } from '../../../src/infra/logic/logic-backend.js';
import {
  sqliteRenderStores,
  type RenderStore,
  type RenderStoreFactory,
  type StoredRender,
} from '../../../src/infra/render/render-store.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { SYSTEM_ACTOR } from '../../../src/infra/tx/tx-record.js';
import { buildProject } from '../../helpers/project-builder.js';

let root: string;
// Included, Includer (includes Included), Plain, Calculated.
let keys: string[];
let backend: SearchBackend;
let stores: RenderStoreFactory;
// What was stored, in order.
let puts: { key: string; render: StoredRender }[];
// While set, reading every stored render waits for it; `reading` resolves
// when it starts.
let gate: Promise<void> | undefined;
let reading: () => void;
// While set, the logic engine cannot answer queries.
let logicDown: boolean;
const directories: ProjectDirectory[] = [];

// The stores, recording what is put and gating all().
const recorded: RenderStoreFactory = (project) => {
  const store = stores(project);
  return {
    get: (key) => store.get(key),
    all: async () => {
      if (gate) {
        reading();
        await gate;
      }
      return store.all();
    },
    put: (key, render) => {
      puts.push({ key, render });
      return store.put(key, render);
    },
    remove: (keys) => store.remove(keys),
    clear: () => store.clear(),
  } satisfies RenderStore;
};

const open = async () => {
  const { directory, failed } = await localFolder(root, {
    search: backend,
    renders: recorded,
    logic: (owner) => {
      const real = clingoLogicBackend(owner);
      return {
        begin: () => real.begin(),
        query: (text) =>
          logicDown
            ? Promise.reject(new LogicUnavailableError('down'))
            : real.query(text),
        check: (programs) => real.check(programs),
        exportText: () => real.exportText(),
        close: () => real.close(),
      };
    },
  });
  expect(failed).toEqual([]);
  directories.push(directory);
  return directory;
};

const search = (directory: ProjectDirectory, text: string) =>
  directory.search.query({ text }, () => PERMIT_ALL);

const keysFor = async (directory: ProjectDirectory, text: string) =>
  (await search(directory, text)).hits.map((hit) => hit.key);

const stored = () => stores({ path: '', prefix: 'bgr' }).all();

// Waits for the next read of every stored render, and holds it until the
// returned function is called.
const holdReading = () => {
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (reading = resolve));
  return {
    started,
    release: () => {
      gate = undefined;
      release();
    },
  };
};

beforeEach(async () => {
  puts = [];
  gate = undefined;
  logicDown = false;
  root = await mkdtemp(join(tmpdir(), 'cyberismo-background-'));
  const built = await buildProject({
    prefix: 'bgr',
    fieldTypes: [{ name: 'echo', dataType: 'shortText' }],
    cardTypes: [
      {
        name: 'page',
        customFields: [{ name: 'echo', isCalculated: true }],
        alwaysVisibleFields: ['echo'],
      },
    ],
    calculations: {
      echo:
        'fieldCalculated(Card, "bgr/fieldTypes/echo", Title) :- ' +
        'field(Card, "title", Title), Title = "Original".\n',
    },
    cards: [
      { title: 'Included', content: 'Marmalade recipe.' },
      { title: 'Includer', content: 'See below.' },
      { title: 'Plain', content: 'Nothing to render.' },
      { title: 'Original' },
    ],
  });
  keys = built.keys;
  await writeFile(
    join(built.path, 'cardRoot', keys[1], 'index.adoc'),
    `See below.\n\n{{#include}}"cardKey": "${keys[0]}"{{/include}}\n`,
  );
  await rename(built.path, join(root, 'bgr'));
  const cache = await openCacheDb({ memory: true });
  backend = sqliteSearchBackend(cache);
  stores = sqliteRenderStores(cache);
});

afterEach(async () => {
  vi.useRealTimers();
  gate = undefined;
  for (const directory of directories.splice(0)) await directory.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('the background pass', () => {
  it('is stale while a pass is pending or running, and finds the rendered text and calculated values once it has ended', async () => {
    const directory = await open();
    expect(await search(directory, 'marmalade')).toMatchObject({
      hits: [{ key: keys[0] }],
      stale: false,
    });
    directory.search.catchUpInBackground();
    expect(await search(directory, 'marmalade')).toMatchObject({
      hits: [{ key: keys[0] }],
      stale: true,
    });
    expect(await keysFor(directory, 'original')).toEqual([keys[3]]);
    await directory.search.idle();
    expect(await search(directory, 'marmalade')).toMatchObject({
      hits: [{ key: keys[0] }, { key: keys[1], matched: ['rendered'] }],
      stale: false,
    });
    const [calculated] = (await search(directory, 'original')).hits;
    expect(calculated.matched).toEqual([
      'title',
      { field: 'bgr/fieldTypes/echo' },
    ]);
    // Only the cards with macros or calculated values are stored.
    expect([...(await stored()).keys()].sort()).toEqual(
      [keys[1], keys[3]].sort(),
    );

    const ws = await directory.open('bgr', SYSTEM_ACTOR, PERMIT_ALL);
    await ws.cards.edit(keys[2], 'Something else.');
    expect((await search(directory, 'marmalade')).stale).toBe(true);
    await directory.search.idle();
    expect((await search(directory, 'marmalade')).stale).toBe(false);
  });

  it('drops a result made before a newer write to its card', async () => {
    const directory = await open();
    const ws = await directory.open('bgr', SYSTEM_ACTOR, PERMIT_ALL);
    const held = holdReading();
    directory.search.catchUpInBackground();
    const idle = directory.search.idle();
    await held.started;
    // The pass has calculated 'Original' for the card.
    await ws.cards.editField(keys[3], 'title', 'Renamed');
    held.release();
    await idle;
    await directory.search.idle();
    expect(puts.filter((put) => put.key === keys[3])).toEqual([]);
    expect(await keysFor(directory, 'original')).toEqual([]);
  });

  it('does not bring back a card removed during the pass', async () => {
    const directory = await open();
    const ws = await directory.open('bgr', SYSTEM_ACTOR, PERMIT_ALL);
    const held = holdReading();
    directory.search.catchUpInBackground();
    const idle = directory.search.idle();
    await held.started;
    await ws.cards.remove(keys[1]);
    held.release();
    await idle;
    await directory.search.idle();
    expect((await stored()).has(keys[1])).toBe(false);
    expect(await keysFor(directory, 'marmalade')).toEqual([keys[0]]);
  });

  it('keeps the previous render while the logic engine cannot answer', async () => {
    const directory = await open();
    directory.search.catchUpInBackground();
    await directory.search.idle();
    const before = (await stored()).get(keys[1]);
    expect(before?.rendered).toContain('Marmalade');

    const ws = await directory.open('bgr', SYSTEM_ACTOR, PERMIT_ALL);
    await ws.cards.edit(keys[2], 'Something else.');
    // The write's own checks query the engine; its pass is still pending.
    logicDown = true;
    await directory.search.idle();
    expect((await stored()).get(keys[1])).toEqual(before);
    expect(await search(directory, 'marmalade')).toMatchObject({
      hits: [{ key: keys[0] }, { key: keys[1] }],
      stale: false,
    });
  });

  it('renders nothing after a restart when the project files are as they were, and a search without the pass uses the stored renders', async () => {
    const first = await open();
    first.search.catchUpInBackground();
    await first.search.idle();
    await first.close();
    puts = [];

    const second = await open();
    expect(await keysFor(second, 'marmalade')).toEqual([keys[0], keys[1]]);
    second.search.catchUpInBackground();
    await second.search.idle();
    expect(puts).toEqual([]);
  });

  it('renders every card with macros again under a new renderer version', async () => {
    const first = await open();
    first.search.catchUpInBackground();
    await first.search.idle();
    await first.close();
    const store = stores({ path: '', prefix: 'bgr' });
    const old = (await store.get(keys[1]))!;
    await store.put(keys[1], { ...old, renderer: RENDERER_VERSION - 1 });
    puts = [];

    const second = await open();
    second.search.catchUpInBackground();
    await second.search.idle();
    expect(puts.map((put) => put.key)).toEqual([keys[1]]);
    expect(puts[0].render.renderer).toBe(RENDERER_VERSION);
  });

  it('renders every card with macros again after midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const directory = await open();
    directory.search.catchUpInBackground();
    await directory.search.idle();
    puts = [];
    // The midnight timer is the only one left.
    vi.advanceTimersToNextTimer();
    expect((await search(directory, 'marmalade')).stale).toBe(true);
    await directory.search.idle();
    expect(puts.map((put) => put.key)).toEqual([keys[1]]);
  });
});

describe('capped', () => {
  it('keeps text up to the cap, and cuts longer text at the end of a word', () => {
    expect(capped('short text')).toEqual({ text: 'short text', cut: false });
    const word = 'abcdefghi ';
    const long = word.repeat(RENDERED_CAP / word.length + 5);
    const { text, cut } = capped(long);
    expect(cut).toBe(true);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(RENDERED_CAP);
    expect(text.endsWith('abcdefghi')).toBe(true);
  });
});
