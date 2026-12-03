// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { GitSourceLayer } from '../../../src/infra/modules/source-git.js';
import {
  commitSymlinkRepo,
  LINK_PATH,
  readCheckedOut,
  repoConfig,
} from '../../helpers/symlink-repo.js';

const root = mkdtempSync(join(tmpdir(), 'cyberismo-module-symlinks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('git source layer with a committed symlink', () => {
  it('fetches the symlink as a plain file holding the link text', async () => {
    const origin = join(root, 'origin');
    const target = commitSymlinkRepo(origin, join(root, 'secret.txt'));
    // file:// so that --depth applies, as it does for a remote.
    const url = pathToFileURL(origin).href;

    const fetched = await new GitSourceLayer().fetch(
      { location: url, remoteUrl: url },
      join(root, 'staged'),
      'mod',
    );

    expect(readCheckedOut(join(fetched, LINK_PATH))).toEqual({
      content: target,
      symlink: false,
    });
    expect(repoConfig(fetched, 'core.symlinks')).toBe('false');
  });
});
