// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { pathExists, resolveTilde } from '../../shared/utils/file-utils.js';
import { errorFunction } from '../../shared/utils/error-utils.js';

/**
 * Whether the folder at `path` is a project: it has `.cards` and `cardRoot`.
 */
export function isProjectFolder(path: string): boolean {
  return pathExists(join(path, '.cards')) && pathExists(join(path, 'cardRoot'));
}

/**
 * The project folders at `root`: `root` itself when it is a project, else its
 * subfolders that are, two levels deep at most. A project's own subfolders
 * are not searched.
 * @throws if `root` is not a folder.
 */
export async function projectFolders(root: string): Promise<string[]> {
  const rootPath = resolve(resolveTilde(root));
  if (isProjectFolder(rootPath)) {
    return [rootPath];
  }
  try {
    await readdir(rootPath);
  } catch {
    throw new Error(
      `Cannot scan for projects: '${rootPath}' does not exist or is not a directory`,
    );
  }

  const found: string[] = [];
  async function collect(path: string, depth: number) {
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const child = join(path, entry.name);
      if (isProjectFolder(child)) {
        found.push(child);
      } else if (depth > 0) {
        await collect(child, depth - 1);
      }
    }
  }
  await collect(rootPath, 1);
  return found;
}

/**
 * The project folders at `root` with the prefix each one's configuration
 * names, and the folders inside `root` it skipped because their
 * configuration names no prefix or name, with the reason.
 * @throws if `root` is not a folder, or is a project without a valid
 *   configuration.
 */
export async function configuredFolders(root: string): Promise<{
  folders: { path: string; prefix: string }[];
  skipped: { path: string; reason: string }[];
}> {
  const direct = isProjectFolder(resolve(resolveTilde(root)));
  const folders: { path: string; prefix: string }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const path of await projectFolders(root)) {
    try {
      folders.push({ path, prefix: prefixOf(path) });
    } catch (error) {
      if (direct) {
        throw error;
      }
      skipped.push({ path, reason: errorFunction(error) });
    }
  }
  return { folders, skipped };
}

const CONFIG_FILE = join('.cards', 'local', 'cardsConfig.json');

// The prefix in the configuration of the project at `path`. Errors name the
// configuration file relative to `path`, so that they can be shown to users
// who must not see the server's paths.
function prefixOf(path: string): string {
  let config: { cardKeyPrefix?: string; name?: string } | undefined;
  try {
    config = JSON.parse(readFileSync(join(path, CONFIG_FILE), 'utf-8'));
  } catch (error) {
    const reason =
      error instanceof SyntaxError
        ? `Invalid JSON in '${CONFIG_FILE}': ${error.message}`
        : `Cannot read '${CONFIG_FILE}': ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}`;
    throw new Error(reason, { cause: error });
  }
  if (!config?.cardKeyPrefix || !config?.name) {
    throw new Error(
      `Invalid project configuration in '${CONFIG_FILE}': missing cardKeyPrefix or name`,
    );
  }
  return config.cardKeyPrefix;
}
