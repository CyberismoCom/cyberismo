// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { cloneProject } from '../../../src/api/directory/clone-project.js';
import {
  commitLink,
  commitSymlinkRepo,
  git,
  LINK_PATH,
  readCheckedOut,
  repoConfig,
} from '../../helpers/symlink-repo.js';

const root = mkdtempSync(join(tmpdir(), 'cyberismo-clone-symlinks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const secret = join(root, 'secret.txt');
const origin = join(root, 'origin');
const target = commitSymlinkRepo(origin, secret);

describe('cloneProject', () => {
  it('checks a committed symlink out as a plain file holding the link text', async () => {
    const {
      folders: [project],
    } = await cloneProject(origin, join(root, 'clones'));

    expect(readCheckedOut(join(project.path, LINK_PATH))).toEqual({
      content: target,
      symlink: false,
    });
    expect(repoConfig(project.path, 'core.symlinks')).toBe('false');
  });

  it('keeps checking symlinks out as plain files on a later pull', async () => {
    const {
      folders: [project],
    } = await cloneProject(origin, join(root, 'pulled'));
    commitLink(origin, 'cardRoot/later.txt', secret);

    git(project.path, 'pull', '-q');

    expect(readCheckedOut(join(project.path, 'cardRoot', 'later.txt'))).toEqual(
      { content: secret, symlink: false },
    );
  });
});
