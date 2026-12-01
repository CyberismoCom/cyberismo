// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { cloneProject } from '../../../src/api/directory/clone-project.js';
import {
  commitSymlinkRepo,
  git,
  LINK_PATH,
  repoConfig,
} from '../../helpers/symlink-repo.js';

const root = mkdtempSync(join(tmpdir(), 'cyberismo-clone-symlinks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const secret = join(root, 'secret.txt');
writeFileSync(secret, 'outside the repository');
const origin = join(root, 'origin');
const target = commitSymlinkRepo(origin, secret);

describe('cloneProject', () => {
  it('checks a committed symlink out as a plain file holding the link text', async () => {
    const [project] = await cloneProject(origin, join(root, 'clones'));

    const link = join(project.path, LINK_PATH);
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(readFileSync(link, 'utf8')).toBe(target);
    expect(repoConfig(project.path, 'core.symlinks')).toBe('false');
  });

  it('keeps checking symlinks out as plain files on a later pull', async () => {
    const [project] = await cloneProject(origin, join(root, 'pulled'));
    symlinkSync(secret, join(origin, 'cardRoot', 'later.txt'));
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', 'Add another symlink');

    git(project.path, 'pull', '-q');

    const later = join(project.path, 'cardRoot', 'later.txt');
    expect(lstatSync(later).isSymbolicLink()).toBe(false);
    expect(readFileSync(later, 'utf8')).toBe(secret);
  });
});
