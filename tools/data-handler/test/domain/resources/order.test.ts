// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type * as Fs from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { projects, spec } from './fixture.js';

// Bun gives directory entries in no defined order. Listing them in reverse
// shows that the order of the resources does not come from the listing.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const readdirSync = ((...args: Parameters<typeof fs.readdirSync>) =>
    [...fs.readdirSync(...args)].reverse()) as typeof fs.readdirSync;
  return { ...fs, default: { ...fs, readdirSync }, readdirSync };
});

const open = projects();

describe('the order of resources, whatever the directory listing gives', () => {
  const expected = [
    'test/fieldTypes/level',
    'test/fieldTypes/note',
    'test/fieldTypes/size',
    'test/fieldTypes/spare',
    'mod/fieldTypes/mfield',
  ];

  it("lists the project's resources by name, then its modules'", async () => {
    const { ws } = await open(spec);

    expect(await ws.resources.list('fieldTypes')).toEqual(expected);
  });

  it("gives the project's contents by name, then its modules'", async () => {
    const { ws } = await open(spec);

    expect(
      (await ws.resources.contents('fieldTypes')).map((item) => item.name),
    ).toEqual(expected);
  });
});
