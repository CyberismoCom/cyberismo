// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getLogger } from '@cyberismo/node-common/log';

import type { Migration } from '../migration-interfaces.js';

const logger = getLogger({ module: 'migrations' });

/**
 * Migration from schema version 5 to 6
 *
 * Changes:
 * - Introduces the `field` macro, which shows and edits a card field in
 *   card content, optionally of another card (`cardKey`). This requires no
 *   file changes; the version bump fences older tooling from projects that
 *   use the macro.
 *
 * Idempotent: it changes no files.
 */
const migration: Migration = async () => {
  logger.info('Added the field macro; no files change');
};

export default migration;
