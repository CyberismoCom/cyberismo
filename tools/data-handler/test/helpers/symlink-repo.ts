// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Where the committed symlink sits in the repository. */
export const LINK_PATH = join('cardRoot', 'link.txt');

/** Runs git in `cwd` with a committer identity set. */
export const git = (cwd: string, ...args: string[]) =>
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
    { cwd, stdio: 'pipe' },
  ).toString();

/**
 * Commits a project at `repo` whose cardRoot holds a symlink to `target`,
 * a file outside the repository. Returns the link text git stores.
 */
export function commitSymlinkRepo(repo: string, target: string): string {
  mkdirSync(join(repo, '.cards', 'local'), { recursive: true });
  mkdirSync(join(repo, 'cardRoot'), { recursive: true });
  writeFileSync(
    join(repo, '.cards', 'local', 'cardsConfig.json'),
    JSON.stringify({ cardKeyPrefix: 'sym', name: 'Symlink project' }),
  );
  symlinkSync(target, join(repo, LINK_PATH));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'core.symlinks=true', 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'Add a symlink');
  return target;
}

/** The value of a config key in the repository at `repo`. */
export function repoConfig(repo: string, key: string): string {
  return git(repo, 'config', '--local', '--get', key).trim();
}
