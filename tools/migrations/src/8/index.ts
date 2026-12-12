// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Migration } from '../migration-interfaces.js';

// A mustache, `{{...}}` or `{{{...}}}`. Text outside mustaches is left alone.
const MUSTACHE = /\{\{[\s\S]*?\}\}/g;
// The helper name, called with an argument: not part of a longer name or a
// path such as `clingoEscape.value` or `this.clingoEscape`.
const HELPER_CALL = /(?<![\w./-])clingoEscape(?=\s)/g;

const renameHelper = (content: string) =>
  content.replace(MUSTACHE, (mustache) =>
    mustache.replace(HELPER_CALL, 'logicEscape'),
  );

/**
 * Migration from schema version 7 to 8
 *
 * Changes:
 * - Renames the `clingoEscape` Handlebars helper to `logicEscape`. Calls in
 *   the Handlebars templates (`*.hbs`) of `.cards/local/` and of every
 *   installed module tree under `.cards/modules/` are rewritten.
 * - Introduces the `action` macro, which runs a logic program as a button
 *   in report templates. This requires no file changes; the version bump
 *   fences older tooling from projects that use it.
 * - `templateCardKey` field facts carry the template card key as a constant,
 *   not a string, so they unify with card keys in other facts. Rules that
 *   compare it to a quoted string must drop the quotes; this cannot be
 *   rewritten safely and is left to the project.
 *
 * Idempotent: a template without `clingoEscape` is left untouched.
 */
const migration: Migration = async (context) => {
  console.log(
    `Migrating from schema version ${context.fromVersion} to ${context.toVersion}`,
  );
  console.log('Schema changes:');
  console.log('  - Added the action macro');
  console.log('  - Renamed the clingoEscape helper to logicEscape');
  console.log(
    '  - templateCardKey facts hold the key as a constant; rules that compare it to a quoted string must drop the quotes',
  );

  const roots = [join(context.cardsConfigPath, 'local')];
  const modulesFolder = join(context.cardsConfigPath, 'modules');
  for (const entry of await readdirOrEmpty(modulesFolder)) {
    if (entry.isDirectory()) roots.push(join(modulesFolder, entry.name));
  }

  let changed = 0;
  for (const root of roots) {
    for (const file of await templates(root)) {
      const content = await readFile(file, 'utf-8');
      const updated = renameHelper(content);
      if (updated !== content) {
        await writeFile(file, updated, 'utf-8');
        console.log(`Renamed clingoEscape to logicEscape in '${file}'.`);
        changed++;
      }
    }
  }
  if (changed === 0) {
    console.log('No templates call clingoEscape.');
  }
};

async function templates(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdirOrEmpty(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await templates(path)));
    } else if (entry.isFile() && entry.name.endsWith('.hbs')) {
      files.push(path);
    }
  }
  return files;
}

async function readdirOrEmpty(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    return [];
  }
}

export default migration;
