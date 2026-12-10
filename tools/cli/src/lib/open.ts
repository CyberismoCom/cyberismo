// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { dirname, join, resolve } from 'node:path';

import {
  openProjectAt,
  PERMIT_ALL,
  projectInfoAt,
  Validate,
  type Workspace,
  type WorkspaceOptions,
} from '@cyberismo/data-handler';
import {
  pathExists,
  resolveTilde,
} from '@cyberismo/data-handler/utils/file-utils';
import type { AllCommandOptions } from '../options.js';
import { gitAuthor } from './git-author.js';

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
    // The CLI is the local user's own: they may do anything in the project.
    open = await openProjectAt(
      projectPath,
      actor,
      PERMIT_ALL,
      identity,
      checkoutOptions,
    );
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

// The prefix of the command's project, read without opening it; undefined
// when the project or its configuration is not found.
export function projectPrefixOf(
  options: AllCommandOptions,
): string | undefined {
  try {
    return projectInfoAt(projectPathOf(options)).prefix;
  } catch {
    return undefined;
  }
}

// The handle for a command's project.
export async function openWorkspace(
  options: AllCommandOptions,
): Promise<Workspace> {
  return openProject({
    projectPath: projectPathOf(options),
    autocommit: options.autocommit,
    autopush: options.autopush,
  });
}
