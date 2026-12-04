// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** What the tests of changesets share: actors, git and folders. */

export const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;
export const annsAgent = { ...ann, agent: { name: 'Helper' } } as const;
export const bob = { kind: 'user', id: 'bob', name: 'Bob' } as const;
export const sync = { kind: 'connector', id: 'sync', name: 'Sync' } as const;
export const identity = { name: 'Ann', email: 'ann@example.com' };

/** Runs git in `cwd`, and gives what it printed. */
export const git = (cwd: string, ...args: string[]) =>
  promisify(execFile)('git', args, { cwd }).then(({ stdout }) => stdout);

/** Runs 'git commit' in `cwd` with `args`, as 'Test', without signing. */
export const commit = (cwd: string, ...args: string[]) =>
  git(
    cwd,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    ...args,
  );

/** Commits every change in the repository of `cwd`, as 'Test'. */
export async function commitAll(cwd: string, message: string) {
  await git(cwd, 'add', '-A');
  await commit(cwd, '--quiet', '-m', message);
}

const removals: string[] = [];

/** A new empty folder, without symbolic links in its path. */
export async function tempDir(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), name)));
  removals.push(dir);
  return dir;
}

/** Removes the folders that tempDir made. Call after each test. */
export async function removeTempDirs() {
  for (const path of removals.splice(0)) {
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
  }
}
