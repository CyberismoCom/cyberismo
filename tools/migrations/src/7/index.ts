// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { getLogger } from '@cyberismo/node-common/log';

import type { Migration } from '../migration-interfaces.js';

const logger = getLogger({ module: 'migrations' });

/**
 * Migration from schema version 6 to 7
 *
 * Changes:
 * - Introduces the `createLinks` macro and the `quoted` Handlebars helper.
 *   This requires no file changes; the version bump fences older tooling
 *   from projects that use them.
 *
 * Idempotent: it changes no files.
 */
const migration: Migration = async () => {
  logger.info(
    'Added the createLinks macro and the quoted helper; no files change',
  );
};

export default migration;
