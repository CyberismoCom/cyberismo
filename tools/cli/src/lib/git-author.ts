// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { CommitIdentity } from '@cyberismo/data-handler';
import type { ActorRef } from '@cyberismo/model';

const run = promisify(execFile);

/** Who acts when git names no author: someone at this machine. */
const LOCAL_ACTOR: ActorRef = {
  kind: 'user',
  id: 'local',
  name: 'Local user',
};

/**
 * The git author configured for `path`, resolved as git does:
 * GIT_AUTHOR_*, then author.*, then user.*. Either part is unset when git
 * names none, or git cannot be run.
 */
export async function gitAuthorConfig(
  path: string,
): Promise<{ name?: string; email?: string }> {
  // Plain git, which sees the whole environment (GIT_CONFIG_* included); an
  // unset key exits with an error.
  const config = async (key: string) => {
    try {
      const { stdout } = await run('git', ['config', '--get', key], {
        cwd: path,
      });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  };
  return {
    name:
      process.env.GIT_AUTHOR_NAME ||
      (await config('author.name')) ||
      (await config('user.name')),
    email:
      process.env.GIT_AUTHOR_EMAIL ||
      (await config('author.email')) ||
      (await config('user.email')),
  };
}

/**
 * The actor of the caller's writes in `path`, and their commit identity: the
 * configured git author, or the local actor (with git resolving the commit
 * author) when git names no one.
 */
export async function gitAuthor(
  path: string,
): Promise<{ actor: ActorRef; identity?: CommitIdentity }> {
  const { name, email } = await gitAuthorConfig(path);
  if (name && email) {
    return {
      actor: { kind: 'user', id: email, name },
      identity: { name, email },
    };
  }
  return { actor: LOCAL_ACTOR };
}
