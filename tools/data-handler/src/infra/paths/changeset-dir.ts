// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, sep, win32 } from 'node:path';

import { isInside } from '../../shared/utils/file-utils.js';

// Folders that tools skip or own: a worktree inside one would be missed by
// the validator, or swept away with the folder.
const REFUSED_SEGMENTS = new Set(['.git', 'node_modules', 'modules']);

/**
 * The folder that changeset worktrees go to by default. On Windows it is
 * `%LOCALAPPDATA%\cyberismo\changesets`, or else
 * `<home>\AppData\Local\cyberismo\changesets`; elsewhere
 * `$XDG_STATE_HOME/cyberismo/changesets`, or else
 * `~/.local/state/cyberismo/changesets`. Worktrees are caches that are
 * checked out again from their branches, so a lost folder loses no work.
 * @param env Environment to read LOCALAPPDATA or XDG_STATE_HOME from.
 * @param home Home folder of the user.
 * @param platform The operating system, as `process.platform` names it.
 */
export function defaultChangeSetsDir(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    // A relative path would depend on the working folder
    const local = env.LOCALAPPDATA;
    return win32.join(
      local && win32.isAbsolute(local)
        ? local
        : win32.join(home, 'AppData', 'Local'),
      'cyberismo',
      'changesets',
    );
  }
  // The XDG spec says to ignore a relative path
  const state = env.XDG_STATE_HOME;
  return join(
    state && isAbsolute(state) ? state : join(home, '.local', 'state'),
    'cyberismo',
    'changesets',
  );
}

// The real path of a folder that may not exist yet: that of its nearest
// existing parent, with the rest of the path appended.
async function realpathOfNew(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) {
      throw error;
    }
    return join(await realpathOfNew(parent), basename(path));
  }
}

// Why the folder at the real path `path` must not hold changeset
// worktrees, if it must not.
async function refusal(path: string, root: string) {
  if (path.split(sep).some((segment) => REFUSED_SEGMENTS.has(segment))) {
    return "The changeset folder must not be inside a '.git', 'node_modules' or 'modules' folder";
  }
  if (isInside(path, await realpath(root))) {
    return 'The changeset folder must not be inside the folder of the projects';
  }
  return undefined;
}

const UNUSABLE = 'The changeset folder cannot be created or written';

/**
 * Checks the folder for changeset worktrees without creating it. It must
 * not be inside the folder of the projects, nor inside a `.git`,
 * `node_modules` or `modules` folder. Whether it can be created and
 * written is known only once prepareChangeSetsDir creates it.
 * @param dir The folder, absolute.
 * @param root Folder of the projects.
 * @returns the real path the folder has, or will have once it is created;
 *   or, if it cannot be used, why, in words that hold no paths.
 */
export async function checkChangeSetsDir(
  dir: string,
  root: string,
): Promise<{ dir: string } | { reason: string }> {
  if (!isAbsolute(dir)) {
    return { reason: 'The changeset folder must be an absolute path' };
  }
  let resolved: string;
  try {
    // Fails when a parent is a file or cannot be read
    resolved = await realpathOfNew(dir);
  } catch {
    return { reason: UNUSABLE };
  }
  const refused = await refusal(resolved, root);
  return refused ? { reason: refused } : { dir: resolved };
}

/**
 * Checks the folder for changeset worktrees as checkChangeSetsDir does,
 * then creates it and checks it again. It must be writable.
 * @param dir The folder, absolute.
 * @param root Folder of the projects.
 * @returns the real path of the folder; or, if it cannot be used, why, in
 *   words that hold no paths.
 */
export async function prepareChangeSetsDir(
  dir: string,
  root: string,
): Promise<{ dir: string } | { reason: string }> {
  // Checked before the folder is created, so that none is made where it
  // must not be.
  const checked = await checkChangeSetsDir(dir, root);
  if ('reason' in checked) {
    return checked;
  }
  let real: string;
  try {
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK);
    real = await realpath(dir);
  } catch {
    return { reason: UNUSABLE };
  }
  const refused = await refusal(real, root);
  return refused ? { reason: refused } : { dir: real };
}

/**
 * Folder of a changeset's worktree:
 * `<dir>/<repository>/<project>/<id>`, where the repository is named by a
 * hash of its shared git folder and the project by its path in the
 * repository.
 * @param dir Folder for changeset worktrees.
 * @param commonDir Real path of the repository's shared git folder.
 * @param pathInRepo Path of the project in the repository; '' for the root.
 * @param id The changeset.
 */
export function changeSetWorktreeFolder(
  dir: string,
  commonDir: string,
  pathInRepo: string,
  id: string,
): string {
  const repository = createHash('sha1')
    .update(commonDir)
    .digest('hex')
    .slice(0, 12);
  return join(dir, repository, encodeURIComponent(pathInRepo || '/'), id);
}
