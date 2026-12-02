// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where the committed symlink sits in the repository, in git's notation. */
export const LINK_PATH = 'cardRoot/link.txt';

const run = (cwd: string, args: string[], input?: string) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, input, stdio: 'pipe' },
  ).toString();

/** Runs git in `cwd` with a committer identity set. */
export const git = (cwd: string, ...args: string[]) => run(cwd, args);

/**
 * Commits a symlink at `path` (git notation) pointing to `target`. The link
 * goes straight into the index, so no symlink is made on disk and the test
 * runs where the OS refuses to create one.
 */
export function commitLink(repo: string, path: string, target: string) {
  const blob = run(repo, ['hash-object', '-w', '--stdin'], target).trim();
  git(repo, 'update-index', '--add', '--cacheinfo', `120000,${blob},${path}`);
  git(repo, 'commit', '-q', '-m', `Add a symlink at ${path}`);
}

/**
 * Commits a project at `repo` whose cardRoot holds a symlink to `target`,
 * a file outside the repository. Returns the link text git stores.
 */
export function commitSymlinkRepo(repo: string, target: string): string {
  mkdirSync(join(repo, '.cards', 'local'), { recursive: true });
  writeFileSync(
    join(repo, '.cards', 'local', 'cardsConfig.json'),
    JSON.stringify({ cardKeyPrefix: 'sym', name: 'Symlink project' }),
  );
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  commitLink(repo, LINK_PATH, target);
  return target;
}

/** The value of a config key in the repository at `repo`. */
export function repoConfig(repo: string, key: string): string {
  return git(repo, 'config', '--local', '--get', key).trim();
}

/**
 * The text of the file at `path`, and whether the path is a symlink. Reads
 * first and checks afterwards, so the check never decides what is read.
 */
export function readCheckedOut(path: string) {
  const content = readFileSync(path, 'utf8');
  return { content, symlink: lstatSync(path).isSymbolicLink() };
}

/** Whether this OS lets the tests create symlinks (Windows often does not). */
export const canSymlink = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'cyberismo-symlink-probe-'));
  try {
    writeFileSync(join(dir, 'target'), '');
    symlinkSync(join(dir, 'target'), join(dir, 'link'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
