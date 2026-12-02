// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  afterEach,
  beforeAll,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { GitSourceLayer } from '../../../src/infra/modules/source-git.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';

vi.mock('simple-git', () => {
  const cloneMock = vi.fn();
  const simpleGit = vi.fn(() => ({ clone: cloneMock }));
  return { simpleGit, __cloneMock: cloneMock };
});

describe('modules/source-git', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('listRemoteVersions delegates to GitManager for https sources', async () => {
    const spy = vi
      .spyOn(GitManager, 'listRemoteVersionTags')
      .mockResolvedValue(['2.0.0', '1.0.0']);
    const layer = new GitSourceLayer();

    const versions = await layer.listRemoteVersions(
      'https://example.com/repo.git',
    );
    expect(versions).toEqual(['2.0.0', '1.0.0']);
    expect(spy).toHaveBeenCalledWith('https://example.com/repo.git');
  });

  it('listRemoteVersions prefers remoteUrl over location when provided', async () => {
    const spy = vi
      .spyOn(GitManager, 'listRemoteVersionTags')
      .mockResolvedValue([]);
    const layer = new GitSourceLayer();

    await layer.listRemoteVersions(
      'https://example.com/repo.git',
      'https://u:t@example.com/repo.git',
    );
    expect(spy).toHaveBeenCalledWith('https://u:t@example.com/repo.git');
  });

  describe('fetch', () => {
    let tmpRoot: string;

    beforeAll(async () => {
      tmpRoot = await mkdtemp(join(tmpdir(), 'source-git-fetch-test-'));
    });

    afterAll(async () => {
      await rm(tmpRoot, { recursive: true, force: true });
    });

    it('wraps clone errors with "Failed to clone module" message', async () => {
      const { __cloneMock } = (await import('simple-git')) as unknown as {
        __cloneMock: ReturnType<typeof vi.fn>;
      };
      __cloneMock.mockRejectedValueOnce(new Error('authentication required'));

      const layer = new GitSourceLayer();
      await expect(
        layer.fetch(
          {
            location: 'https://example.com/repo.git',
            remoteUrl: 'https://example.com/repo.git',
          },
          tmpRoot,
          'my-module',
        ),
      ).rejects.toThrow(
        "Failed to clone module 'my-module': authentication required",
      );
    });

    it('rethrows non-Error clone failures as-is', async () => {
      const { __cloneMock } = (await import('simple-git')) as unknown as {
        __cloneMock: ReturnType<typeof vi.fn>;
      };
      const sentinel = 'raw string rejection';
      __cloneMock.mockRejectedValueOnce(sentinel);

      const layer = new GitSourceLayer();
      await expect(
        layer.fetch(
          {
            location: 'https://example.com/repo.git',
            remoteUrl: 'https://example.com/repo.git',
          },
          tmpRoot,
          'my-module',
        ),
      ).rejects.toBe(sentinel);
    });

    it('returns the destination path on a successful clone', async () => {
      const { __cloneMock } = (await import('simple-git')) as unknown as {
        __cloneMock: ReturnType<typeof vi.fn>;
      };
      __cloneMock.mockResolvedValueOnce(undefined);

      const layer = new GitSourceLayer();
      const result = await layer.fetch(
        {
          location: 'https://example.com/repo.git',
          remoteUrl: 'https://example.com/repo.git',
        },
        tmpRoot,
        'my-module',
      );

      expect(result).toBe(join(tmpRoot, 'my-module'));
    });

    it('refuses a name outside the destination folder before removing anything', async () => {
      const { __cloneMock } = (await import('simple-git')) as unknown as {
        __cloneMock: ReturnType<typeof vi.fn>;
      };
      __cloneMock.mockClear();
      const destRoot = join(tmpRoot, 'dest');
      const keep = join(tmpRoot, 'evil', 'keep.txt');
      await mkdir(join(tmpRoot, 'evil'), { recursive: true });
      await writeFile(keep, 'keep');

      const layer = new GitSourceLayer();
      await expect(
        layer.fetch(
          {
            location: 'https://example.com/repo.git',
            remoteUrl: 'https://example.com/repo.git',
          },
          destRoot,
          '../evil',
        ),
      ).rejects.toThrow('is not a valid folder name inside');
      expect(existsSync(keep)).toBe(true);
      expect(__cloneMock).not.toHaveBeenCalled();
    });
  });
});
