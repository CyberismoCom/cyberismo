// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { simpleGit } from 'simple-git';

import { MOCK_USER_ID } from '@cyberismo/backend';

/** The git identity of the local user. A value that git does not have is undefined. */
export interface GitUser {
  name?: string;
  email?: string;
}

/**
 * Reads user.name and user.email from the git configuration.
 * @param baseDir Directory whose git configuration is read. Default: the current directory.
 */
export async function gitUser(baseDir?: string): Promise<GitUser> {
  const git = baseDir ? simpleGit(baseDir) : simpleGit();
  const name = (await git.getConfig('user.name')).value || undefined;
  const email = (await git.getConfig('user.email')).value || undefined;
  return { name, email };
}

// Name and email of the local user when git has none, as in `cyberismo app`.
const DEFAULT_NAME = 'Local Admin';
const DEFAULT_EMAIL = 'admin@cyberismo.local';

/**
 * The local user: the user of `cyberismo app` (MOCK_USER_ID), so that an
 * agent, the app and the CLI share the changeset that the user made
 * active. Name and email come from git, and default as in the app.
 * @param baseDir Directory whose git configuration is read. Default: the current directory.
 */
export async function localUser(
  baseDir?: string,
): Promise<{ id: string; name: string; email: string }> {
  const git = await gitUser(baseDir);
  return {
    id: MOCK_USER_ID,
    name: git.name ?? DEFAULT_NAME,
    email: git.email ?? DEFAULT_EMAIL,
  };
}
