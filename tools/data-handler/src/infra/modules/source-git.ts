// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

import { getLogger } from '@cyberismo/node-common/log';

import {
  ModuleRequestError,
  redactUserinfo,
} from '../../shared/exceptions/index.js';
import { childPath } from '../../shared/utils/file-utils.js';
import { createGit, gitTimeout } from '../git/git-config.js';
import { parseCardsConfig } from '../paths/cards-config.js';
import { GitManager } from '../git/git-manager.js';
import { parseSealFileName, type SealFile } from '../replay-log/seal-files.js';
import { versionToTag, type Version } from '../../shared/utils/version.js';
import type { FetchTarget, SourceLayer } from './source.js';
import type { Source } from '@cyberismo/model';
import type { ProjectSettings } from '@cyberismo/model';

const logger = getLogger({ module: 'gitSource' });

function cloneOptions(ref?: string): string[] {
  // A clone's own -c is saved into the clone's config, so later pulls keep
  // checking symlinks out as plain files.
  const options = ['-c', 'core.symlinks=false', '--depth', '1'];
  if (ref) {
    options.push('--branch', ref);
  }
  return options;
}

/**
 * Source layer for git remotes (HTTPS and SSH). Shallow-clones the
 * target (`--depth 1`, optional `--branch <ref>`) and queries version
 * tags via `GitManager.listRemoteVersionTags`.
 */
export class GitSourceLayer implements SourceLayer {
  async fetch(
    target: FetchTarget,
    destRoot: string,
    nameHint: string,
  ): Promise<string> {
    const destinationPath = childPath(destRoot, nameHint);

    await mkdir(destRoot, { recursive: true });
    await rm(destinationPath, { recursive: true, force: true });

    const git = createGit({ timeout: gitTimeout() });

    try {
      await git.clone(
        target.remoteUrl,
        destinationPath,
        cloneOptions(target.ref),
      );
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(
          `Failed to clone module '${nameHint}': ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }

    return destinationPath;
  }

  supportsVersioning(): boolean {
    return true;
  }

  async listRemoteVersions(
    location: string,
    remoteUrl?: string,
  ): Promise<string[]> {
    return GitManager.listRemoteVersionTags(remoteUrl ?? location);
  }

  // Per-repo blobless clones reused across readMetadata calls.
  private repos = new Map<string, Promise<string>>();

  private ensureRepo(url: string): Promise<string> {
    let p = this.repos.get(url);
    if (!p) {
      p = (async () => {
        const dir = await mkdtemp(join(tmpdir(), 'cyb-meta-'));
        try {
          const git = createGit({ timeout: gitTimeout() });
          // All refs, no checkout, blobs lazy. Fall back to a full clone if the
          // server rejects partial clone.
          try {
            await git.clone(url, dir, ['--no-checkout', '--filter=blob:none']);
          } catch {
            await git.clone(url, dir, ['--no-checkout']);
          }
          return dir;
        } catch (e) {
          this.repos.delete(url); // don't cache the failure
          await rm(dir, { recursive: true, force: true }).catch((error) =>
            logger.warn(
              { err: error },
              'Cannot remove a temporary module clone',
            ),
          );
          throw e;
        }
      })();
      this.repos.set(url, p);
    }
    return p;
  }

  async readMetadata(
    source: Source,
    version: Version | null,
    remoteUrl?: string,
  ): Promise<{ config: ProjectSettings; seals: SealFile[] }> {
    const ref = version === null ? 'HEAD' : versionToTag(version);
    const g = createGit({
      baseDir: await this.ensureRepo(remoteUrl ?? source.location),
    });
    let config: ProjectSettings;
    try {
      config = parseCardsConfig(
        JSON.parse(
          await g.raw([
            'cat-file',
            '-p',
            `${ref}:.cards/local/cardsConfig.json`,
          ]),
        ),
        `${redactUserinfo(source.location)} at ${ref}`,
      );
    } catch (error) {
      // The remote answered; its tag or config is what is wrong.
      throw new ModuleRequestError(
        `Cannot read the module configuration of '${redactUserinfo(source.location)}' at ${ref}`,
        error instanceof Error ? redactUserinfo(error.message) : undefined,
      );
    }
    let seals: SealFile[];
    try {
      const listing = await g.raw([
        'ls-tree',
        '--name-only',
        ref,
        '.cards/local/migrations/',
      ]);
      seals = listing
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => parseSealFileName(basename(s)))
        .filter((s): s is SealFile => s !== undefined);
    } catch (error) {
      // A missing migrations folder lists as empty; this is a git failure.
      // git's text can quote the remote URL, credentials included.
      logger.warn(
        {
          reason:
            error instanceof Error
              ? redactUserinfo(error.message)
              : String(error),
        },
        `Cannot list the migration logs of '${redactUserinfo(source.location)}' at ${ref}; reading it as having none`,
      );
      seals = [];
    }
    return { config, seals };
  }

  /** Remove cached clones; called once a solve finishes. */
  async dispose(): Promise<void> {
    const paths = [...this.repos.values()];
    this.repos.clear();
    for (const p of paths) {
      // ensureRepo already tried to remove a failed clone and warned if it
      // could not; its error carries the credentialed clone URL.
      const dir = await p.catch(() => undefined);
      if (dir === undefined) continue;
      try {
        await rm(dir, { recursive: true, force: true });
      } catch (error) {
        logger.warn({ err: error }, 'Cannot remove a temporary module clone');
      }
    }
  }
}
