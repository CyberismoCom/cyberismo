// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// node
import { basename, join, relative } from 'node:path';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';

import type { Warning } from '@cyberismo/model';
import { createGit, gitTimeout } from '../../infra/git/git-config.js';
import { configuredFolders } from '../../infra/paths/project-folders.js';
import { pathExists } from '../../shared/utils/file-utils.js';
import { getLogger } from '@cyberismo/node-common/log';

const logger = getLogger({ module: 'create' });

/**
 * Clones a git repository into the given destination directory.
 * Clones to a temporary location first, validates that the repository
 * contains at least one Cyberismo project, then moves it to the final path.
 * @param url Git URL to clone (https:// or git@)
 * @param destPath Parent directory where the repo will be cloned into
 * @returns The cloned repository's projects, with their configured prefixes,
 *   and a warning for each cloned folder skipped for an invalid configuration
 * @throws if the clone fails or has no valid project; the message then names
 *   the folders skipped and why
 */
export async function cloneProject(
  url: string,
  destPath: string,
): Promise<{
  folders: { path: string; prefix: string }[];
  warnings: Warning[];
}> {
  const repoName = basename(url, '.git').replace(/[^\w.-]/g, '_');
  const finalPath = join(destPath, repoName);

  if (pathExists(finalPath)) {
    throw new Error(`Destination '${repoName}' already exists`);
  }

  // Clone to a temp directory in destPath so rename works (same filesystem)
  await mkdir(destPath, { recursive: true });
  let tempDir: string | undefined;
  let tempClonePath!: string;
  let folders: { path: string; prefix: string }[];
  let warnings: Warning[];

  try {
    tempDir = await mkdtemp(join(destPath, '.cyberismo-clone-'));
    tempClonePath = join(tempDir, repoName);
    const git = createGit({ timeout: gitTimeout() });
    await git.clone(url, tempClonePath, ['-c', 'core.symlinks=false']);

    // Validate that the cloned repo contains Cyberismo projects
    let skipped: { path: string; reason: string }[];
    ({ folders, skipped } = await configuredFolders(tempClonePath));
    // Named relative to destPath: the warnings reach clients, who must not
    // see the server's paths, the temporary clone's least of all.
    warnings = skipped.map(({ path, reason }) =>
      invalidFolderWarning(
        join(repoName, relative(tempClonePath, path)),
        reason,
      ),
    );
    if (folders.length === 0) {
      throw new Error(
        [
          'Cloned repository does not contain any Cyberismo projects',
          ...warnings.map((warning) => warning.message),
        ].join('; '),
      );
    }

    // Move to the final destination
    await rename(tempClonePath, finalPath);
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Failed to clone repository '${url}': ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    // Clean up on failure. On success rename() has already moved tempClonePath
    // so rm with force:true is a no-op. Both paths are handled uniformly here.
    const cleanupPath = tempDir ?? tempClonePath;
    if (cleanupPath) {
      await rm(cleanupPath, { recursive: true, force: true }).catch((err) => {
        logger.warn(err, `Failed to clean up temporary path '${cleanupPath}'`);
      });
    }
  }

  const cloned = (path: string) =>
    join(finalPath, relative(tempClonePath, path));
  return {
    folders: folders.map(({ path, prefix }) => ({
      path: cloned(path),
      prefix,
    })),
    warnings,
  };
}

/**
 * The warning for a project folder skipped for an invalid configuration.
 * @param path The folder relative to the projects directory.
 */
export function invalidFolderWarning(path: string, reason: string): Warning {
  return {
    code: 'invalid-project-folder',
    message: `Skipped the folder '${path}': ${reason}`,
    details: { path },
  };
}
