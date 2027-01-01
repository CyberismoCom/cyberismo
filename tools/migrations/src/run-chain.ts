// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getLogger } from '@cyberismo/node-common/log';
import { writeJsonFile } from 'write-json-file';

import { availableMigrations, migration, SCHEMA_VERSION } from './registry.js';

const logger = getLogger({ module: 'migrations' });

/**
 * A migration chain that stopped part way. The steps before the failing
 * one stay applied on disk, and a rerun starts after them, so `notes`
 * holds their notes for the user: no later run reports them again.
 */
export class MigrationChainError extends Error {
  readonly notes: string[];

  constructor(message: string, notes: string[], options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationChainError';
    this.notes = [...notes];
  }
}

/**
 * Run the contiguous migration chain from `fromVersion` up to
 * SCHEMA_VERSION against a bare `.cards` tree, in-process.
 *
 * Mechanism only: each migration runs directly and `schemaVersion` is
 * stamped into cardsConfig.json after each successful step. Callers own
 * validation policy. The tree may lack `cardRoot`; migrations tolerate
 * its absence.
 *
 * @returns the migrations' notes for the user, in chain order
 * @throws MigrationChainError when a step or its schemaVersion stamp
 *   fails, carrying the notes of the steps that completed
 */
export async function runMigrationChain(
  root: string,
  fromVersion: number,
): Promise<string[]> {
  const cardsConfigPath = join(root, '.cards');
  const configFile = join(cardsConfigPath, 'local', 'cardsConfig.json');
  const versions = availableMigrations().filter(
    (v) => v > fromVersion && v <= SCHEMA_VERSION,
  );

  // The chain must be contiguous from fromVersion+1 up to SCHEMA_VERSION.
  let expected = fromVersion + 1;
  for (const v of versions) {
    if (v !== expected) {
      throw new Error(
        `No migration path from schema ${fromVersion} to ${SCHEMA_VERSION}: migration ${expected} is missing`,
      );
    }
    expected = v + 1;
  }
  if (expected !== SCHEMA_VERSION + 1) {
    throw new Error(
      `No migration path from schema ${fromVersion} to ${SCHEMA_VERSION}: migration ${expected} is missing`,
    );
  }

  const notes: string[] = [];
  let current = fromVersion;
  for (const v of versions) {
    const step = migration(v);
    if (!step) {
      throw new MigrationChainError(`Migration ${v} is not registered`, notes);
    }
    logger.info(`Migrating from schema version ${current} to ${v}`);
    try {
      const stepNotes = await step({
        cardRootPath: join(root, 'cardRoot'),
        cardsConfigPath,
        fromVersion: current,
        toVersion: v,
      });
      // Raw file I/O: the migration may have rewritten cardsConfig.json on
      // disk, so no in-memory settings object can be trusted to re-save it.
      const raw = JSON.parse(await readFile(configFile, 'utf-8')) as Record<
        string,
        unknown
      >;
      raw.schemaVersion = v;
      await writeJsonFile(configFile, raw, { indent: 4 });
      // A step that is not stamped runs again, and reports its notes then.
      notes.push(...(stepNotes ?? []));
    } catch (error) {
      throw new MigrationChainError(
        `Migration to schema ${v} failed: ${error instanceof Error ? error.message : String(error)}`,
        notes,
        { cause: error },
      );
    }
    current = v;
  }
  return notes;
}
