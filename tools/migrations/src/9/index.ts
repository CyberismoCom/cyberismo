// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Migration } from '../migration-interfaces.js';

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
const migration: Migration = async (context) => {
  console.log(
    `Migrating from schema version ${context.fromVersion} to ${context.toVersion}`,
  );
  console.log('Schema changes:');
  console.log(
    '  - Added the variant option to the action, createCards and createLinks macros',
  );
  console.log('No data transformation required.');
};

export default migration;
