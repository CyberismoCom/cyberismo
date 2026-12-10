// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, expect, it } from 'vitest';
import { logToStream } from '@cyberismo/node-common/log';

import { localFolder } from '../../../src/api/directory/local-folder.js';
import { PERMIT_ALL } from '../../../src/api/authorization.js';
import { buildProject } from '../../helpers/project-builder.js';

const actor = { kind: 'user', id: 'ann', name: 'Ann' } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let records: any[] = [];
const stream = { write: (line: string) => records.push(JSON.parse(line)) };

afterEach(() => {
  logToStream({ stream: { write: () => {} } });
  records = [];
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
