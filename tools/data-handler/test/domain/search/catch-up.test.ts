// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchBackend } from '@cyberismo/model';

import { openCacheDb } from '../../../src/infra/cache-db.js';
import {
  sqliteRenderStores,
  type RenderStore,
} from '../../../src/infra/render/render-store.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { catchUp } from '../../../src/domain/search/catch-up.js';
import { Checkout } from '../../../src/state/checkout/checkout.js';
import {
  buildProject,
  type BuiltProject,
} from '../../helpers/project-builder.js';

let project: BuiltProject;
let renders: RenderStore;
const opened: Checkout[] = [];

const open = async () => {
  const checkout = await Checkout.open(project.path);
  opened.push(checkout);
  return checkout;
};

const backendFor = async () =>
  sqliteSearchBackend(await openCacheDb({ memory: true }));

const keysIn = async (backend: SearchBackend) =>
  [...(await backend.knownHashes('cup')).keys()].sort();

beforeEach(async () => {
  project = await buildProject({
    prefix: 'cup',
    cards: [
      { title: 'First', content: 'alpha' },
      { title: 'Second', content: 'beta' },
    ],
    templates: [{ name: 't', cards: [{ title: 'Template card' }] }],
  });
  renders = sqliteRenderStores(await openCacheDb({ memory: true }))({
    path: project.path,
    prefix: 'cup',
  });
});

afterEach(async () => {
  for (const checkout of opened.splice(0)) await checkout.dispose();
  await project.cleanup();
});

describe('catchUp', () => {
  it('indexes the project cards, and not the template cards', async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend, renders);
    expect(await keysIn(backend)).toEqual([...project.keys].sort());
  });

  it('upserts nothing when no hash changed', async () => {
    const backend = await backendFor();
    const checkout = await open();
    await catchUp(checkout, backend, renders);
    const upsert = vi.spyOn(backend, 'upsert');
    await catchUp(checkout, backend, renders);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('removes a card the project no longer holds', async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend, renders);
    const [gone, kept] = project.keys;
    await rm(join(project.path, 'cardRoot', gone), { recursive: true });
    await catchUp(await open(), backend, renders);
    expect(await keysIn(backend)).toEqual([kept]);
  });

  it("indexes a card's new content on the next open", async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend, renders);
    const file = join(project.path, 'cardRoot', project.keys[0], 'index.adoc');
    expect(await readFile(file, 'utf-8')).toBe('alpha');
    await writeFile(file, 'gamma');
    await catchUp(await open(), backend, renders);
    const found = async (text: string) =>
      (await backend.search({ text, projects: ['cup'], limit: 10, offset: 0 }))
        .hits;
    expect(await found('gamma')).toEqual([
      { project: 'cup', key: project.keys[0] },
    ]);
    expect(await found('alpha')).toEqual([]);
  });

  it('rebuilds a lost index', async () => {
    const checkout = await open();
    await catchUp(checkout, await backendFor(), renders);
    const lost = await backendFor();
    await catchUp(checkout, lost, renders);
    expect(await keysIn(lost)).toEqual([...project.keys].sort());
    const { hits } = await lost.search({
      text: 'beta',
      projects: ['cup'],
      limit: 10,
      offset: 0,
    });
    expect(hits).toEqual([{ project: 'cup', key: project.keys[1] }]);
  });

  it('builds each document with its stored render, and drops the render of a card that is gone', async () => {
    const backend = await backendFor();
    const [gone, kept] = project.keys;
    const render = {
      rendered: 'Quince',
      fields: {},
      links: [],
      projectHash: 'h',
      renderer: 1,
      renderedAt: 0,
    };
    await renders.put(gone, render);
    await renders.put(kept, render);
    await rm(join(project.path, 'cardRoot', gone), { recursive: true });
    await catchUp(await open(), backend, renders);
    const { hits } = await backend.search({
      text: 'quince',
      projects: ['cup'],
      limit: 10,
      offset: 0,
    });
    expect(hits).toEqual([{ project: 'cup', key: kept }]);
    expect([...(await renders.all()).keys()]).toEqual([kept]);
  });
});
