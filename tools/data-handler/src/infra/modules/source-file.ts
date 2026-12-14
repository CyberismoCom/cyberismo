// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { lstat, mkdir } from 'node:fs/promises';
import { resolve as pathResolve } from 'node:path';

import { ProjectPaths } from '../paths/project-paths.js';
import {
  childPath,
  copyDir,
  deleteDir,
  isValidFolderName,
  pathExists,
} from '../../shared/utils/file-utils.js';
import { listSealFiles, type SealFile } from '../replay-log/seal-files.js';
import { readModuleConfig } from '../paths/cards-config.js';

import {
  isFileLocation,
  stripFileProtocol,
} from '../../shared/utils/location.js';
import type { FetchTarget, SourceLayer } from './source.js';
import type { ProjectSettings, Source } from '@cyberismo/model';

/**
 * Rejects a source whose `.cards`, resources folder, configuration file or
 * migrations folder is a symbolic link, so neither the metadata nor the
 * staged copy is read from the link's target. copyDir rejects the links
 * inside the resources folder. A missing path is left for the read that
 * needs it to report.
 */
async function rejectLinks(paths: ProjectPaths): Promise<void> {
  for (const path of [
    paths.internalRootFolder,
    paths.resourcesFolder,
    paths.configurationFile,
    paths.migrationLogFolder,
  ]) {
    const stats = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (stats?.isSymbolicLink()) {
      throw new Error(`Cannot read '${path}': it is a symbolic link`);
    }
  }
}

/**
 * Source layer for `file:` URLs and bare filesystem paths.
 *
 * File sources do not support versioning: `supportsVersioning` returns
 * `false` and `listRemoteVersions` returns `[]`. `fetch` stages
 * the referenced project's resources into `destRoot/<nameHint>/.cards/local/`
 * so the applier can treat every staged module uniformly — there is no
 * longer a "live checkout" path that must not be touched. Only the
 * resources subfolder is copied; the rest of the host project (`.temp/`,
 * `.cards/modules/`, working files) is intentionally left out so a
 * file source pointing at a project that itself has imports does not
 * snowball.
 */
export class FileSourceLayer implements SourceLayer {
  async fetch(
    target: FetchTarget,
    destRoot: string,
    nameHint: string,
  ): Promise<string> {
    const sourcePath = isFileLocation(target.location)
      ? pathResolve(stripFileProtocol(target.location))
      : pathResolve(target.location);

    if (isFileLocation(target.location)) {
      // Preserve the validation messages previously emitted by
      // `applier.validateFileSources`.
      const folder = stripFileProtocol(target.location);
      if (!isValidFolderName(folder)) {
        throw new Error(
          `Input validation error: folder name is invalid '${folder}'`,
        );
      }
      if (!pathExists(folder)) {
        throw new Error(
          `Input validation error: cannot find workspace '${folder}'`,
        );
      }
    } else if (!pathExists(sourcePath)) {
      throw new Error(
        `Input validation error: cannot find workspace '${sourcePath}'`,
      );
    }

    const stagedPath = childPath(destRoot, nameHint);
    // Idempotent re-stage: callers may invoke fetch repeatedly within a
    // single operation (prefetch + resolve), and a leftover from an
    // earlier run must not bleed into the new staging.
    await deleteDir(stagedPath);

    const sourcePaths = new ProjectPaths(sourcePath);
    await rejectLinks(sourcePaths);
    const sourceResources = sourcePaths.resourcesFolder;
    const stagedResources = new ProjectPaths(stagedPath).resourcesFolder;
    await mkdir(stagedResources, { recursive: true });
    await copyDir(sourceResources, stagedResources);
    return stagedPath;
  }

  supportsVersioning(): boolean {
    return false;
  }

  async listRemoteVersions(): Promise<string[]> {
    return [];
  }

  async readMetadata(
    source: Source,
  ): Promise<{ config: ProjectSettings; seals: SealFile[] }> {
    const base = stripFileProtocol(source.location);
    await rejectLinks(new ProjectPaths(base));
    const config = await readModuleConfig(base);
    const seals = await listSealFiles(
      new ProjectPaths(base).migrationLogFolder,
    );
    return { config, seals };
  }
}
