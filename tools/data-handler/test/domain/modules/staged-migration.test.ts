// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import { logToStream } from '@cyberismo/node-common/log';
import { ensureStagedSchemas } from '../../../src/domain/modules/staged-migration.js';
import { copyDir } from '../../../src/shared/utils/file-utils.js';
import { readJsonFileSync } from '../../../src/shared/utils/json.js';

import type { ResolvedModule } from '../../../src/domain/resources/changes/replay/module-types.js';

const testDir = join(import.meta.dirname, 'tmp-staged-migration-tests');
const stagedPath = join(testDir, 'staged');
const configPath = join(stagedPath, '.cards', 'local', 'cardsConfig.json');
const oldSnapshot = join(
  stagedPath,
  '.cards',
  'local',
  'migrations',
  'migrationLog_1.0.0.jsonl',
);

function setSchemaVersion(version: number | undefined) {
  const config = readJsonFileSync(configPath) as Record<string, unknown>;
  if (version === undefined) {
    delete config.schemaVersion;
  } else {
    config.schemaVersion = version;
  }
  writeFileSync(configPath, JSON.stringify(config, null, 4));
}

function entry(): ResolvedModule {
  return {
    declaration: {
      project: 'mini',
      name: 'decision',
      source: { location: `file:${stagedPath}` },
    },
    remoteUrl: '',
    stagedPath,
  };
}

describe('ensureStagedSchemas', () => {
  beforeEach(async () => {
    rmSync(testDir, { recursive: true, force: true });
    mkdirSync(testDir, { recursive: true });
    await copyDir('test/test-data/valid/decision-records', stagedPath);
    mkdirSync(join(stagedPath, '.cards', 'local', 'migrations'), {
      recursive: true,
    });
    writeFileSync(oldSnapshot, '{}\n', 'utf-8');
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
    logToStream({ stream: { write: () => {} } });
  });

  it('migrates an older staged tree up to the current schema', async () => {
    setSchemaVersion(4);
    await ensureStagedSchemas([entry()]);
    const config = readJsonFileSync(configPath) as { schemaVersion: number };
    expect(config.schemaVersion).toBe(SCHEMA_VERSION);
    // migration 5 removed the old-format snapshot, proving it ran
    expect(existsSync(oldSnapshot)).toBe(false);
  });

  it("logs the migration and the module's notes", async () => {
    const records: Array<{ level: number; msg: string }> = [];
    logToStream({
      stream: { write: (line) => records.push(JSON.parse(line)) },
    });
    setSchemaVersion(7);

    await ensureStagedSchemas([entry()]);

    const fromModules = records.filter(
      (r) => (r as { module?: string }).module === 'modules',
    );
    expect(fromModules).toContainEqual(
      expect.objectContaining({
        level: 30,
        msg: `Migrated staged module 'decision' from schema 7 to ${SCHEMA_VERSION}`,
      }),
    );
    expect(fromModules).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: expect.stringMatching(
          /^Module 'decision' after migration: .*templateCardKey/,
        ),
      }),
    );
  });

  it('leaves a current staged tree untouched', async () => {
    await ensureStagedSchemas([entry()]);
    expect(existsSync(oldSnapshot)).toBe(true);
  });

  it('refuses a staged tree newer than the tool', async () => {
    setSchemaVersion(SCHEMA_VERSION + 1);
    await expect(ensureStagedSchemas([entry()])).rejects.toThrow(
      'Upgrade cyberismo',
    );
  });

  it('refuses a staged tree without a schema version', async () => {
    setSchemaVersion(undefined);
    await expect(ensureStagedSchemas([entry()])).rejects.toThrow(
      "no 'schemaVersion'",
    );
  });

  it('refuses when the migration chain cannot reach the current schema', async () => {
    setSchemaVersion(0);
    await expect(ensureStagedSchemas([entry()])).rejects.toThrow(
      'No migration path',
    );
  });
});
