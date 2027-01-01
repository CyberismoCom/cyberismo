// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { logToStream } from '@cyberismo/node-common/log';

import { runMigrationChain } from '../src/run-chain.js';
import { SCHEMA_VERSION } from '../src/registry.js';

const testDir = join(import.meta.dirname, 'tmp-migration-log-tests');

describe('migration output', () => {
  let records: Array<{ module?: string; msg?: string }>;

  beforeEach(() => {
    records = [];
    logToStream({
      stream: { write: (line) => records.push(JSON.parse(line)) },
    });
    const local = join(testDir, '.cards', 'local');
    mkdirSync(local, { recursive: true });
    writeFileSync(
      join(local, 'cardsConfig.json'),
      JSON.stringify({ schemaVersion: 7, modules: [] }),
    );
  });

  afterEach(() => {
    logToStream({ stream: { write: () => {} } });
    rmSync(testDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('logs each step instead of printing it', async () => {
    const log = vi.spyOn(console, 'log');

    await runMigrationChain(testDir, 7);

    expect(log).not.toHaveBeenCalled();
    const messages = records
      .filter((r) => r.module === 'migrations')
      .map((r) => r.msg);
    expect(messages).toContain(
      'Added the action macro; no files change for it',
    );
    for (let v = 8; v <= SCHEMA_VERSION; v++) {
      expect(messages).toContain(
        `Migrating from schema version ${v - 1} to ${v}`,
      );
    }
  });
});
