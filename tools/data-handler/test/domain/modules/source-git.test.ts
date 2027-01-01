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
  type Mock,
} from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { logToStream } from '@cyberismo/node-common/log';

import { GitSourceLayer } from '../../../src/infra/modules/source-git.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';

vi.mock('simple-git', () => {
  const cloneMock = vi.fn();
  const rawMock = vi.fn();
  const simpleGit = vi.fn(() => ({ clone: cloneMock, raw: rawMock }));
  return { simpleGit, __cloneMock: cloneMock, __rawMock: rawMock };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>();
  return { ...actual, rm: vi.fn(actual.rm) };
});

async function gitMocks() {
  return (await import('simple-git')) as unknown as {
    __cloneMock: Mock<
      (url: string, dir: string, options: string[]) => Promise<void>
    >;
    __rawMock: Mock<(args: string[]) => Promise<string>>;
  };
}

const credentialedUrl = 'https://user:secret@example.com/repo.git';

/** simple-git puts the failing command, URL included, on its errors. */
function gitError(message: string, commands: string[]): Error {
  return Object.assign(new Error(message), { task: { commands } });
}

/** Runs `action` with logging captured, and returns the parsed records. */
async function captureLog(
  action: () => Promise<unknown>,
): Promise<Record<string, unknown>[]> {
  const lines: string[] = [];
  logToStream({ stream: { write: (line) => lines.push(line) } });
  try {
    await action();
  } finally {
    logToStream({ stream: { write: () => {} } });
  }
  return lines.map((line) => JSON.parse(line));
}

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

  describe('readMetadata and dispose', () => {
    const config = JSON.stringify({
      cardKeyPrefix: 'aaa',
      name: 'aaa',
      modules: [],
    });

    afterEach(async () => {
      const { __cloneMock, __rawMock } = await gitMocks();
      __cloneMock.mockReset();
      __rawMock.mockReset();
    });

    it('logs a failed listing of migration logs without credentials and reads none', async () => {
      const { __cloneMock, __rawMock } = await gitMocks();
      __cloneMock.mockResolvedValue(undefined);
      __rawMock.mockImplementation(async (args: string[]) => {
        if (args[0] === 'cat-file') return config;
        throw gitError(`fatal: unable to access '${credentialedUrl}/'`, args);
      });
      const layer = new GitSourceLayer();

      let seals: unknown;
      const records = await captureLog(async () => {
        ({ seals } = await layer.readMetadata(
          { location: credentialedUrl },
          null,
        ));
        await layer.dispose();
      });

      expect(seals).toEqual([]);
      expect(records).toContainEqual(
        expect.objectContaining({
          level: 40,
          msg: "Cannot list the migration logs of 'https://example.com/repo.git' at HEAD; reading it as having none",
          reason: "fatal: unable to access 'https://example.com/repo.git/'",
        }),
      );
      expect(JSON.stringify(records)).not.toContain('secret');
    });

    it('dispose logs a temporary clone it cannot remove', async () => {
      const { __cloneMock, __rawMock } = await gitMocks();
      __cloneMock.mockResolvedValue(undefined);
      __rawMock.mockImplementation(async (args: string[]) =>
        args[0] === 'cat-file' ? config : '',
      );
      const layer = new GitSourceLayer();
      await layer.readMetadata({ location: credentialedUrl }, null);
      const cloneDir = __cloneMock.mock.calls[0][1] as string;
      vi.mocked(rm).mockRejectedValueOnce(new Error('EBUSY: resource busy'));

      try {
        const records = await captureLog(() => layer.dispose());

        expect(records).toContainEqual(
          expect.objectContaining({
            level: 40,
            msg: 'Cannot remove a temporary module clone',
            err: expect.objectContaining({ message: 'EBUSY: resource busy' }),
          }),
        );
      } finally {
        await rm(cloneDir, { recursive: true, force: true });
      }
    });

    it('dispose skips a clone that fails while it waits, and logs nothing of it', async () => {
      const { __cloneMock } = await gitMocks();
      let failClone = () => {};
      __cloneMock.mockImplementation(
        (url: string, dir: string, options: string[]) =>
          new Promise((_resolve, reject) => {
            failClone = () =>
              reject(gitError('clone failed', ['clone', url, dir, ...options]));
          }),
      );
      const layer = new GitSourceLayer();
      const read = layer
        .readMetadata({ location: credentialedUrl }, null)
        .catch((error: unknown) => error);

      const records = await captureLog(async () => {
        const disposed = layer.dispose();
        await vi.waitFor(() => expect(__cloneMock).toHaveBeenCalled());
        failClone();
        await vi.waitFor(() => expect(__cloneMock).toHaveBeenCalledTimes(2));
        failClone();
        await disposed;
        await read;
      });

      expect(records).not.toContainEqual(
        expect.objectContaining({
          msg: 'Cannot remove a temporary module clone',
        }),
      );
      expect(JSON.stringify(records)).not.toContain('secret');
    });

    it('logs a failed clone whose temporary folder cannot be removed', async () => {
      const { __cloneMock } = await gitMocks();
      __cloneMock.mockRejectedValue(new Error('clone failed'));
      vi.mocked(rm).mockRejectedValueOnce(new Error('EBUSY: resource busy'));
      const layer = new GitSourceLayer();

      let failure: unknown;
      const records = await captureLog(async () => {
        failure = await layer
          .readMetadata({ location: 'https://example.com/repo.git' }, null)
          .catch((error: unknown) => error);
      });
      await rm(__cloneMock.mock.calls[0][1] as string, {
        recursive: true,
        force: true,
      });

      expect(failure).toEqual(new Error('clone failed'));
      expect(records).toContainEqual(
        expect.objectContaining({
          level: 40,
          msg: 'Cannot remove a temporary module clone',
          err: expect.objectContaining({ message: 'EBUSY: resource busy' }),
        }),
      );
    });
  });
});
