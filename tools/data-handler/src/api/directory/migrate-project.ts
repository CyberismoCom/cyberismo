// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { runMigrationChain, SCHEMA_VERSION } from '@cyberismo/migrations';

import { ProjectPaths } from '../../infra/paths/project-paths.js';
import { readJsonFile } from '../../shared/utils/json.js';

/**
 * The schema version of the project at `projectRoot`, read from its files,
 * whatever version that is.
 * @param projectRoot Absolute path to the project root
 * @returns the version; undefined when the project has none set
 * @throws if the configuration file cannot be read
 */
export async function schemaVersionOf(
  projectRoot: string,
): Promise<number | undefined> {
  const config = await readJsonFile(
    new ProjectPaths(projectRoot).configurationFile,
  );
  const version: unknown = config?.schemaVersion;
  return typeof version === 'number' ? version : undefined;
}

/**
 * Migrate a project's schema to the tool's current version.
 *
 * Deliberately independent of Checkout and Workspace: migrate must
 * work on trees written by older schemas, which current project loading
 * may not accept. Reads schemaVersion via raw file I/O and delegates to
 * the in-process chain runner. Migrations modify the project in place;
 * version control is the safety net for recovering from a failure.
 *
 * @param projectRoot Absolute path to the project root
 * @returns Human-readable result message; throws on failure
 */
export async function migrateProject(projectRoot: string): Promise<string> {
  const currentVersion = await schemaVersionOf(projectRoot);
  if (currentVersion === undefined) {
    throw new Error('Project has no schema version set');
  }

  if (currentVersion > SCHEMA_VERSION) {
    throw new Error(
      `Schema version mismatch: project is at schema version ${currentVersion}, this tool supports up to ${SCHEMA_VERSION}. Upgrade cyberismo.`,
    );
  }

  if (currentVersion === SCHEMA_VERSION) {
    return `Project is already at version ${currentVersion}. No migration needed.`;
  }

  await runMigrationChain(projectRoot, currentVersion);

  return `Successfully migrated from version ${currentVersion} to ${SCHEMA_VERSION}. Run 'cyberismo validate' to check the project.`;
}
