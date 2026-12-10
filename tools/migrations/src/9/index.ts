// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getLogger } from '@cyberismo/node-common/log';

import type { Migration } from '../migration-interfaces.js';

const logger = getLogger({ module: 'migrations' });

/**
 * Migration from schema version 8 to 9
 *
 * Changes:
 * - Adds the `variant` option to the `action`, `createCards` and
 *   `createLinks` macros. Older tooling rejects the option, as these macro
 *   schemas allow no unknown properties. This requires no file changes; the
 *   version bump fences older tooling from projects that use it.
 *
 * Idempotent: it changes no files.
 */
const migration: Migration = async () => {
  logger.info(
    'Added the variant option to the action, createCards and createLinks macros; no files change',
  );
};

export default migration;
