// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { MigrationChainError, runMigrationChain } from '../src/run-chain.js';

import type { Migration } from '../src/migration-interfaces.js';

const mocked = vi.hoisted(() => ({
  SCHEMA_VERSION: 7,
  migrations: {} as Record<number, Migration>,
}));

vi.mock('../src/registry.js', () => ({
  SCHEMA_VERSION: mocked.SCHEMA_VERSION,
  availableMigrations: () =>
    Object.keys(mocked.migrations)
      .map(Number)
      .sort((a, b) => a - b),
  migration: (version: number) => mocked.migrations[version],
}));

const testDir = join(import.meta.dirname, 'tmp-run-chain-tests');
const configFile = join(testDir, '.cards', 'local', 'cardsConfig.json');

function writeConfig(schemaVersion: number) {
  mkdirSync(dirname(configFile), { recursive: true });
  writeFileSync(configFile, JSON.stringify({ schemaVersion }, null, 4));
}

function storedVersion(): number {
  return (
    JSON.parse(readFileSync(configFile, 'utf-8')) as { schemaVersion: number }
  ).schemaVersion;
}

describe('runMigrationChain', () => {
  let calls: number[] = [];

  const recording =
    (version: number): Migration =>
    async () => {
      calls.push(version);
    };

  function fillRegistry() {
    for (let v = 2; v <= mocked.SCHEMA_VERSION; v++) {
      mocked.migrations[v] = recording(v);
    }
  }

  beforeEach(() => {
    calls = [];
    rmSync(testDir, { recursive: true, force: true });
    writeConfig(1);
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
    mocked.migrations = {};
    vi.restoreAllMocks();
  });

  it('runs the contiguous chain to SCHEMA_VERSION and stamps each step', async () => {
    fillRegistry();
    await runMigrationChain(testDir, 1);
    expect(calls).toEqual(
      Array.from({ length: mocked.SCHEMA_VERSION - 1 }, (_, i) => i + 2),
    );
    expect(storedVersion()).toBe(mocked.SCHEMA_VERSION);
  });

  it('starts after fromVersion', async () => {
    fillRegistry();
    writeConfig(mocked.SCHEMA_VERSION - 1);
    await runMigrationChain(testDir, mocked.SCHEMA_VERSION - 1);
    expect(calls).toEqual([mocked.SCHEMA_VERSION]);
    expect(storedVersion()).toBe(mocked.SCHEMA_VERSION);
  });

  it('refuses a gapped chain before running anything', async () => {
    fillRegistry();
    delete mocked.migrations[3];
    await expect(runMigrationChain(testDir, 1)).rejects.toThrow(
      'migration 3 is missing',
    );
    expect(calls).toEqual([]);
    expect(storedVersion()).toBe(1);
  });

  it('stops at a failing migration; earlier steps stay stamped', async () => {
    fillRegistry();
    mocked.migrations[3] = async () => {
      throw new Error('boom');
    };
    await expect(runMigrationChain(testDir, 1)).rejects.toThrow(
      'Migration to schema 3 failed: boom',
    );
    expect(calls).toEqual([2]);
    expect(storedVersion()).toBe(2);
  });

  it('returns the notes in chain order, skipping steps without notes', async () => {
    fillRegistry();
    mocked.migrations[2] = async () => ['a'];
    mocked.migrations[4] = async () => ['b'];
    expect(await runMigrationChain(testDir, 1)).toEqual(['a', 'b']);
  });

  it('keeps the notes of completed steps on a failing step', async () => {
    fillRegistry();
    mocked.migrations[2] = async () => ['a'];
    mocked.migrations[4] = async () => ['b'];
    mocked.migrations[5] = async () => {
      throw new Error('boom');
    };
    const error = await runMigrationChain(testDir, 1).catch((e) => e);
    expect(error).toBeInstanceOf(MigrationChainError);
    expect(error.message).toBe('Migration to schema 5 failed: boom');
    expect(error.notes).toEqual(['a', 'b']);
    expect(storedVersion()).toBe(4);
  });

  it('keeps the notes of completed steps when a stamp fails', async () => {
    fillRegistry();
    mocked.migrations[2] = async () => ['a'];
    mocked.migrations[3] = async () => {
      unlinkSync(configFile);
      return ['not stamped'];
    };
    const error = await runMigrationChain(testDir, 1).catch((e) => e);
    expect(error).toBeInstanceOf(MigrationChainError);
    expect(error.message).toMatch(/^Migration to schema 3 failed: /);
    expect(error.notes).toEqual(['a']);
  });
});
