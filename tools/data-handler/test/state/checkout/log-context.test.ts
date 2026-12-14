// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncResource } from 'node:async_hooks';
import type * as Fs from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  getLogger,
  logToStream,
  withLogContext,
} from '@cyberismo/node-common/log';

import { Checkout } from '../../../src/state/checkout/checkout.js';
import { localFolder } from '../../../src/api/directory/local-folder.js';
import { PERMIT_ALL } from '../../../src/api/authorization.js';
import { buildProject } from '../../helpers/project-builder.js';

// Each watcher, with the async context its own events are emitted in.
const watchers = vi.hoisted(
  () => [] as { watcher: Fs.FSWatcher; scope: AsyncResource }[],
);

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const watch = ((...args: Parameters<typeof fs.watch>) => {
    const watcher = fs.watch(...args);
    watchers.push({ watcher, scope: new AsyncResource('FSWatcher') });
    return watcher;
  }) as typeof fs.watch;
  return { ...fs, default: { ...fs, watch }, watch };
});

const actor = { kind: 'user', id: 'ann', name: 'Ann' } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let records: any[] = [];
const stream = { write: (line: string) => records.push(JSON.parse(line)) };

afterEach(() => {
  logToStream({ stream: { write: () => {} } });
  records = [];
  watchers.length = 0;
});

it('logs opening the projects of a folder with their prefix, and adds nothing to what a host runs', async () => {
  const project = await buildProject({
    git: true,
    prefix: 'tagged',
    cards: [{ title: 'A' }],
  });
  try {
    logToStream({ stream, level: 'trace' });
    const { directory } = await localFolder(project.path, {
      autocommit: true,
    });
    const opening = records.splice(0);
    const ws = await directory.open('tagged', actor, PERMIT_ALL);
    await ws.cards.remove(project.keys[0]);
    const operating = records.splice(0);

    // Module-level loggers, made at import, among them.
    expect(opening.map((r) => r.module)).toContain('resourceCache');
    for (const record of opening) {
      expect(record).toMatchObject({ project: 'tagged' });
    }
    // The host sets the context of its own work.
    expect(operating.map((r) => r.module)).toContain('GitManager');
    for (const record of operating) {
      expect(record).not.toHaveProperty('project');
    }
  } finally {
    await project.cleanup();
  }
});

it("does not log a watcher's records with the context the project was opened in", async () => {
  const project = await buildProject({ prefix: 'watched' });
  try {
    logToStream({ stream, level: 'trace' });
    const checkout = await withLogContext({ requestId: 'AAAA-AAAA' }, () =>
      Checkout.open(project.path, { watchResourceChanges: true }),
    );
    const changed = new Promise<void>((resolve) =>
      vi.spyOn(checkout.resources, 'changed').mockImplementation(() => {
        getLogger({ module: 'watcher' }).info('changed');
        resolve();
      }),
    );
    // fs.watch may start reporting a moment after it is created.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await writeFile(join(checkout.paths.resourcesFolder, 'touched.json'), '{}');
    await changed;

    const record = records.find((r) => r.msg === 'changed');
    expect(record).toMatchObject({ project: 'watched' });
    expect(record).not.toHaveProperty('requestId');
    await checkout.dispose();
  } finally {
    await project.cleanup();
  }
});

it("logs a watcher's error with the project, not the context it was opened in", async () => {
  const project = await buildProject({ prefix: 'watched' });
  try {
    logToStream({ stream, level: 'trace' });
    const checkout = await withLogContext({ requestId: 'AAAA-AAAA' }, () =>
      Checkout.open(project.path, { watchResourceChanges: true }),
    );
    const [{ watcher, scope }] = watchers;
    scope.runInAsyncScope(() => watcher.emit('error', new Error('gone')));

    const record = records.find((r) => r.msg === 'Watch error');
    expect(record).toMatchObject({ project: 'watched' });
    expect(record).not.toHaveProperty('requestId');
    await checkout.dispose();
  } finally {
    await project.cleanup();
  }
});
