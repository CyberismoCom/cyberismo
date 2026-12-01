// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { GitSourceLayer } from '../../../src/infra/modules/source-git.js';
import {
  commitSymlinkRepo,
  LINK_PATH,
  repoConfig,
} from '../../helpers/symlink-repo.js';

const root = mkdtempSync(join(tmpdir(), 'cyberismo-module-symlinks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('git source layer with a committed symlink', () => {
  it('fetches the symlink as a plain file holding the link text', async () => {
    const secret = join(root, 'secret.txt');
    writeFileSync(secret, 'outside the repository');
    const origin = join(root, 'origin');
    const target = commitSymlinkRepo(origin, secret);
    // file:// so that --depth applies, as it does for a remote.
    const url = pathToFileURL(origin).href;

    const fetched = await new GitSourceLayer().fetch(
      { location: url, remoteUrl: url },
      join(root, 'staged'),
      'mod',
    );

    const link = join(fetched, LINK_PATH);
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(readFileSync(link, 'utf8')).toBe(target);
    expect(repoConfig(fetched, 'core.symlinks')).toBe('false');
  });
});
