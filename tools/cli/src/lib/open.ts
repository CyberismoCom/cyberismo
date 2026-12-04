// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { dirname, join, resolve } from 'node:path';

import { changeSetOptionsFromEnv } from '@cyberismo/backend';
import {
  ChangeSetsUnavailableError,
  changeSetOfFolder,
  createGit,
  localFolder,
  openProjectAt,
  SYSTEM_ACTOR,
  Validate,
  type ChangeSets,
  type Workspace,
  type WorkspaceOptions,
} from '@cyberismo/data-handler';
import {
  pathExists,
  resolveTilde,
} from '@cyberismo/data-handler/utils/file-utils';
import {
  formatProjectErrors,
  type ActorRef,
  type CommitIdentity,
} from '@cyberismo/model';
import { localUser } from './git-user.js';
import type { AllCommandOptions } from '../options.js';

// Nearest folder at or above 'path' that holds '.cards'; '' if none.
function findProjectRoot(path: string): string {
  if (pathExists(resolve(join(path, '.cards')))) {
    return path;
  }
  const parentPath = resolve(path, '..');
  return parentPath === path ? '' : findProjectRoot(parentPath);
}

/**
 * Resolves the project root: '-p' if given, otherwise the nearest project
 * above the current directory. Exits when there is neither.
 * @returns the project path, or '' when it is not a project (it lacks
 * '.cards' or 'cardRoot').
 */
export function projectRoot(options: { projectPath?: string }): string {
  let path = options.projectPath;
  if (!path) {
    path = findProjectRoot(process.cwd());
    if (path === '') {
      console.error(
        'No path defined with "-p" flag and could not find project. Sorry.',
      );
      process.exit(1);
    }
  }
  path = resolveTilde(path);
  return isProjectFolder(path) ? path : '';
}

// Whether the folder at 'path' is a project: it has '.cards' and 'cardRoot'.
export function isProjectFolder(path: string): boolean {
  return (
    pathExists(resolve(join(path, '.cards'))) &&
    pathExists(resolve(join(path, 'cardRoot')))
  );
}

// The caller's git author, resolved as git does: GIT_AUTHOR_*, then author.*,
// then user.*. Read with a client of its own: the checkout's forces the Bot.
// The system acts when the name or email is unset.
export async function gitAuthor(
  path: string,
): Promise<{ actor: ActorRef; identity?: CommitIdentity }> {
  try {
    const git = createGit({ baseDir: path });
    const config = async (key: string) =>
      (await git.getConfig(key)).value ?? undefined;
    const name =
      process.env.GIT_AUTHOR_NAME ||
      (await config('author.name')) ||
      (await config('user.name'));
    const email =
      process.env.GIT_AUTHOR_EMAIL ||
      (await config('author.email')) ||
      (await config('user.email'));
    if (name && email) {
      return {
        actor: { kind: 'user', id: email, name },
        identity: { name, email },
      };
    }
  } catch {
    // No usable git: the system acts.
  }
  return { actor: SYSTEM_ACTOR };
}

// 'path', or its nearest ancestor that exists.
export function existingAncestor(path: string): string {
  const parent = dirname(path);
  return pathExists(path) || parent === path ? path : existingAncestor(parent);
}

// The process's one handle; replaced when a command chain moves to another
// project (e.g. 'create project' and then its first imports).
let open: Workspace | undefined;

/**
 * The caller's handle over the process's one checkout.
 * @param options Resolved project path and the CLI's checkout options.
 */
export async function openProject(
  options: WorkspaceOptions & { projectPath: string },
): Promise<Workspace> {
  const { projectPath, ...checkoutOptions } = options;
  if (open?.path !== projectPath) {
    open = undefined;
    const { actor, identity } = await gitAuthor(projectPath);
    open = await openProjectAt(projectPath, actor, identity, checkoutOptions);
  }
  return open;
}

// The command's project path; refuses one that is not a project.
export function projectPathOf(options: AllCommandOptions): string {
  const path = options.projectPath || '';
  const projectPath = resolveTilde(projectRoot(options));
  if (!Validate.validateFolder(projectPath)) {
    const errorMessage =
      path === '' || path === undefined
        ? `No 'cardRoot' in the current folder`
        : `Input validation error: folder name '${path}' is invalid`;
    throw new Error(errorMessage);
  }

  if (!pathExists(projectPath)) {
    throw new Error(`Input validation error: cannot find project '${path}'`);
  }
  return projectPath;
}

// The handle for a command's project.
export async function openWorkspace(
  options: AllCommandOptions,
): Promise<Workspace> {
  return openProject({
    projectPath: projectPathOf(options),
    logLevel: options.logLevel,
    autocommit: options.autocommit,
    autopush: options.autopush,
  });
}

/** The changesets of a command's project, opened for the local user. */
export interface OpenedChangeSets {
  changeSets: ChangeSets;
  /** Path of the project in a changeset's worktree: the '-p' to edit it with. */
  pathOf(id: string): Promise<string>;
  /** Closes the project and its changesets. */
  dispose(): Promise<void>;
}

/**
 * The changesets of a command's project, as the local user: the user of
 * `cyberismo app`, so that what the CLI makes active the app and its
 * agents work in. The folder of changeset worktrees and the other changeset
 * options come from the environment, as in the app.
 * @throws ChangeSetsUnavailableError if the project cannot have changesets.
 * @throws Error if the folder is a changeset's, where they are not managed.
 */
export async function openChangeSets(
  options: AllCommandOptions,
): Promise<OpenedChangeSets> {
  const projectPath = projectPathOf(options);
  const { directory, failed } = await localFolder(projectPath, {
    logLevel: options.logLevel,
    autocommit: options.autocommit,
    autopush: options.autopush,
    changeSets: changeSetOptionsFromEnv(),
  });
  const dispose = async () => {
    await directory.dispose?.();
  };
  try {
    if (failed.length > 0) {
      throw new Error(formatProjectErrors(failed));
    }
    const [{ prefix }] = await directory.list();
    const user = await localUser(projectPath);
    const actor: ActorRef = { kind: 'user', id: user.id, name: user.name };
    const identity = { name: user.name, email: user.email };
    const changeSets = await directory.changeSets?.(prefix, actor, identity);
    if (!changeSets) {
      const id = await changeSetOfFolder(projectPath);
      throw id
        ? new Error(
            `This is the folder of changeset ${id}; manage changesets from the project's folder`,
          )
        : new ChangeSetsUnavailableError(prefix);
    }
    return {
      changeSets,
      pathOf: async (id) =>
        (await directory.open(prefix, actor, identity, { target: id })).path,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
