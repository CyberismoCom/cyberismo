// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  changeSetWorktreeFolder,
  checkChangeSetsDir,
  defaultChangeSetsDir,
  prepareChangeSetsDir,
} from '../../../src/infra/paths/changeset-dir.js';
import { isInside } from '../../../src/shared/utils/file-utils.js';

describe('changeset folder', () => {
  let dir: string;
  let root: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'changeset-dir-')));
    root = join(dir, 'projects');
    await mkdir(root);
  });

  afterEach(async () => {
    await chmod(dir, 0o755);
    await rm(dir, { recursive: true, force: true });
  });

  it('defaults to the XDG state folder', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(
        defaultChangeSetsDir(
          { XDG_STATE_HOME: '/state', LOCALAPPDATA: '/local' },
          '/home/ann',
          platform,
        ),
      ).toBe(join('/state', 'cyberismo', 'changesets'));
      expect(defaultChangeSetsDir({}, '/home/ann', platform)).toBe(
        join('/home/ann', '.local', 'state', 'cyberismo', 'changesets'),
      );
      // The XDG spec says to ignore a relative path
      expect(
        defaultChangeSetsDir(
          { XDG_STATE_HOME: 'state' },
          '/home/ann',
          platform,
        ),
      ).toBe(join('/home/ann', '.local', 'state', 'cyberismo', 'changesets'));
    }
  });

  it('defaults to the local application data folder on Windows', () => {
    expect(
      defaultChangeSetsDir(
        {
          LOCALAPPDATA: 'C:\\Users\\ann\\AppData\\Local',
          XDG_STATE_HOME: '/state',
        },
        'C:\\Users\\ann',
        'win32',
      ),
    ).toBe('C:\\Users\\ann\\AppData\\Local\\cyberismo\\changesets');
    // Unset, empty or relative: the folder under the home folder
    for (const env of [{}, { LOCALAPPDATA: '' }, { LOCALAPPDATA: 'Local' }]) {
      expect(defaultChangeSetsDir(env, 'C:\\Users\\ann', 'win32')).toBe(
        'C:\\Users\\ann\\AppData\\Local\\cyberismo\\changesets',
      );
    }
  });

  it('tells whether a path is inside a folder', () => {
    expect(isInside(join(dir, 'a', 'b'), join(dir, 'a'))).toBe(true);
    expect(isInside(join(dir, 'a'), join(dir, 'a'))).toBe(true);
    expect(isInside(join(dir, 'ab'), join(dir, 'a'))).toBe(false);
    expect(isInside(join(dir, '..a'), dir)).toBe(true);
    expect(isInside(dir, join(dir, 'a'))).toBe(false);
  });

  it('creates a folder outside the projects', async () => {
    const wanted = join(dir, 'state', 'changesets');

    expect(await prepareChangeSetsDir(wanted, root)).toEqual({ dir: wanted });
    expect(existsSync(wanted)).toBe(true);
  });

  it('checks a folder without creating it', async () => {
    const wanted = join(dir, 'state', 'changesets');

    expect(await checkChangeSetsDir(wanted, root)).toEqual({ dir: wanted });
    expect(existsSync(wanted)).toBe(false);
    expect(await checkChangeSetsDir(join(root, 'changesets'), root)).toEqual({
      reason:
        'The changeset folder must not be inside the folder of the projects',
    });
    expect(await checkChangeSetsDir('changesets', root)).toEqual({
      reason: 'The changeset folder must be an absolute path',
    });
  });

  it('refuses a folder inside the projects without creating it', async () => {
    const wanted = join(root, 'changesets');

    expect(await prepareChangeSetsDir(wanted, root)).toEqual({
      reason:
        'The changeset folder must not be inside the folder of the projects',
    });
    expect(existsSync(wanted)).toBe(false);
  });

  it.each(['.git', 'node_modules', 'modules'])(
    "refuses a folder inside a '%s' folder",
    async (segment) => {
      const wanted = join(dir, segment, 'changesets');

      expect(await prepareChangeSetsDir(wanted, root)).toEqual({
        reason:
          "The changeset folder must not be inside a '.git', 'node_modules' or 'modules' folder",
      });
      expect(existsSync(wanted)).toBe(false);
    },
  );

  it('refuses a relative folder', async () => {
    expect(await prepareChangeSetsDir('changesets', root)).toEqual({
      reason: 'The changeset folder must be an absolute path',
    });
  });

  it('refuses a folder under a file, without saying where', async () => {
    const file = join(dir, 'file');
    await writeFile(file, '');

    expect(await prepareChangeSetsDir(join(file, 'changesets'), root)).toEqual({
      reason: 'The changeset folder cannot be created or written',
    });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a folder it cannot create',
    async () => {
      const locked = join(dir, 'locked');
      await mkdir(locked);
      await chmod(locked, 0o555);
      try {
        expect(
          await prepareChangeSetsDir(join(locked, 'changesets'), root),
        ).toEqual({
          reason: 'The changeset folder cannot be created or written',
        });
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it('puts a worktree under its repository and project', () => {
    const one = changeSetWorktreeFolder(dir, '/repo/.git', '', 'abcd1234');
    const two = changeSetWorktreeFolder(
      dir,
      '/repo/.git',
      'projects/two',
      'abcd1234',
    );

    expect(one.startsWith(dir)).toBe(true);
    expect(one.slice(dir.length + 1).split(/[\\/]/)).toEqual([
      expect.stringMatching(/^[0-9a-f]{12}$/),
      '%2F',
      'abcd1234',
    ]);
    expect(two.slice(dir.length + 1).split(/[\\/]/)).toEqual([
      one.slice(dir.length + 1).split(/[\\/]/)[0],
      'projects%2Ftwo',
      'abcd1234',
    ]);
    expect(
      changeSetWorktreeFolder(dir, '/other/.git', '', 'abcd1234'),
    ).not.toBe(one);
  });
});
