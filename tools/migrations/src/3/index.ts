// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { getLogger } from '@cyberismo/node-common/log';

import type { Migration } from '../migration-interfaces.js';

const logger = getLogger({ module: 'migrations' });

/**
 * Migration from schema version 2 to 3
 *
 * Changes:
 * - Removes stale migration log files from .cards/local/migrations/
 *
 * Existing projects have migration log entries that predate the new tag-based
 * versioning system. No project has a published version yet, so these logs
 * have no meaningful history. Leaving them would incorrectly trigger the
 * breaking-change gate on the next version bump.
 */
const migration: Migration = async (context) => {
  const migrationsDir = join(context.cardsConfigPath, 'local', 'migrations');

  if (!existsSync(migrationsDir)) {
    logger.info('No pre-versioning migration logs to remove');
    return;
  }

  await rm(migrationsDir, { recursive: true, force: true });
  logger.info(
    'Removed the pre-versioning migration logs in .cards/local/migrations/',
  );
};

export default migration;
