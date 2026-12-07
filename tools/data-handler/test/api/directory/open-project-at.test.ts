// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import { openProjectAt } from '../../../src/api/directory/local-folder.js';
import { folders } from './folder.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import { PERMIT_ALL } from '../../../src/api/authorization.js';

const folder = folders();

const ann = {
  actor: { kind: 'user', id: 'ann', name: 'Ann' },
  identity: { name: 'Ann', email: 'ann@example.com' },
} as const;

function setSchemaVersion(path: string, version: number | undefined) {
  const configPath = join(path, '.cards', 'local', 'cardsConfig.json');
  const config = JSON.parse(readFileSync(configPath, 'utf-8'));
  if (version === undefined) {
    delete config.schemaVersion;
  } else {
    config.schemaVersion = version;
  }
  writeFileSync(configPath, JSON.stringify(config, null, 4));
}

describe('openProjectAt', () => {
  it("gives the actor's handle over a checkout of its own", async () => {
    const { root } = await folder({ prefix: 'one' });
    const path = join(root, 'one');

    const ws = await openProjectAt(path, ann.actor, PERMIT_ALL, ann.identity);
    const other = await openProjectAt(path, ann.actor, PERMIT_ALL);
    expect([ws.path, ws.actor, ws.identity]).toEqual([
      path,
      ann.actor,
      ann.identity,
    ]);
    expect(checkoutOf(other)).not.toBe(checkoutOf(ws));
  });

  it('refuses a folder of projects', async () => {
    const { root } = await folder({ prefix: 'one' });

    await expect(openProjectAt(root, ann.actor, PERMIT_ALL)).rejects.toThrow(
      'is not a workspace',
    );
  });

  it.each([
    ['older', SCHEMA_VERSION - 1, "Run 'cyberismo migrate'"],
    ['newer', SCHEMA_VERSION + 1, 'Upgrade cyberismo'],
    ['missing', undefined, "no 'schemaVersion'"],
  ])(
    'refuses a project whose schema version is %s',
    async (_, version, message) => {
      const { root } = await folder({ prefix: 'one' });
      const path = join(root, 'one');
      setSchemaVersion(path, version);

      await expect(openProjectAt(path, ann.actor, PERMIT_ALL)).rejects.toThrow(
        message,
      );
    },
  );
});
