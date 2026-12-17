// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchBackend } from '@cyberismo/model';

import { openCacheDb } from '../../../src/infra/cache-db.js';
import { sqliteSearchBackend } from '../../../src/infra/search/sqlite-backend.js';
import { catchUp } from '../../../src/domain/search/catch-up.js';
import { Checkout } from '../../../src/state/checkout/checkout.js';
import {
  buildProject,
  type BuiltProject,
} from '../../helpers/project-builder.js';

let project: BuiltProject;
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
});

afterEach(async () => {
  for (const checkout of opened.splice(0)) await checkout.dispose();
  await project.cleanup();
});

describe('catchUp', () => {
  it('indexes the project cards, and not the template cards', async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend);
    expect(await keysIn(backend)).toEqual([...project.keys].sort());
  });

  it('upserts nothing when no hash changed', async () => {
    const backend = await backendFor();
    const checkout = await open();
    await catchUp(checkout, backend);
    const upsert = vi.spyOn(backend, 'upsert');
    await catchUp(checkout, backend);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('removes a card the project no longer holds', async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend);
    const [gone, kept] = project.keys;
    await rm(join(project.path, 'cardRoot', gone), { recursive: true });
    await catchUp(await open(), backend);
    expect(await keysIn(backend)).toEqual([kept]);
  });

  it("indexes a card's new content on the next open", async () => {
    const backend = await backendFor();
    await catchUp(await open(), backend);
    const file = join(project.path, 'cardRoot', project.keys[0], 'index.adoc');
    expect(await readFile(file, 'utf-8')).toBe('alpha');
    await writeFile(file, 'gamma');
    await catchUp(await open(), backend);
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
    await catchUp(checkout, await backendFor());
    const lost = await backendFor();
    await catchUp(checkout, lost);
    expect(await keysIn(lost)).toEqual([...project.keys].sort());
    const { hits } = await lost.search({
      text: 'beta',
      projects: ['cup'],
      limit: 10,
      offset: 0,
    });
    expect(hits).toEqual([{ project: 'cup', key: project.keys[1] }]);
  });
});
