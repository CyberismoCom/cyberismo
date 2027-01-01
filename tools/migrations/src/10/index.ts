// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getLogger } from '@cyberismo/node-common/log';

import type { Migration } from '../migration-interfaces.js';

const logger = getLogger({ module: 'migrations' });

/**
 * Migration from schema version 9 to 10
 *
 * Changes:
 * - Adds the `exitCode` property to the report metadata. Older tooling
 *   rejects the property, as the report schema allows no unknown
 *   properties. This requires no file changes; the version bump fences older
 *   tooling from projects that use it.
 *
 * Idempotent: it changes no files.
 */
const migration: Migration = async () => {
  logger.info(
    'Added the exitCode property to the report metadata; no files change',
  );
};

export default migration;
