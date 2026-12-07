// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { FileSourceLayer } from '../../../src/infra/modules/source-file.js';
import type { SourceLayer } from '../../../src/infra/modules/source.js';
import { ProjectPaths } from '../../../src/infra/paths/project-paths.js';
import { canSymlink } from '../../helpers/symlink-repo.js';

/**
 * Create a project layout at `root` whose resources folder contains
 * the given files (paths relative to the resources folder).
 */
async function makeProjectAt(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  const resources = new ProjectPaths(root).resourcesFolder;
  await mkdir(resources, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(resources, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content);
  }
}

describe('modules/source-file', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'modules-source-file-test-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it('listRemoteVersions returns [] for a file: source', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const versions = await layer.listRemoteVersions('file:/tmp/whatever');
    expect(versions).toEqual([]);
  });

  it('listRemoteVersions returns [] for a bare path', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const versions = await layer.listRemoteVersions('/tmp/whatever');
    expect(versions).toEqual([]);
  });

  it('fetch on a file: source stages the resources subfolder and leaves the original untouched', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'file-dest');
    await mkdir(destRoot, { recursive: true });

    const sourcePath = join(tmpRoot, 'source-tree');
    await makeProjectAt(sourcePath, { 'marker.txt': 'hello' });

    const returnedPath = await layer.fetch(
      {
        location: `file:${sourcePath}`,
        remoteUrl: `file:${sourcePath}`,
      },
      destRoot,
      'my-mod',
    );

    expect(returnedPath).toBe(join(destRoot, 'my-mod'));
    const stagedResources = new ProjectPaths(returnedPath).resourcesFolder;
    expect(await readFile(join(stagedResources, 'marker.txt'), 'utf8')).toBe(
      'hello',
    );

    // Original source must remain intact — file: sources point at the
    // user's checkout and we must not move/delete it.
    const sourceResources = new ProjectPaths(sourcePath).resourcesFolder;
    expect(existsSync(join(sourceResources, 'marker.txt'))).toBe(true);
  });

  it('fetch does not copy ambient parts of the source project (e.g., .temp, .cards/modules)', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'scoped-dest');
    await mkdir(destRoot, { recursive: true });

    const sourcePath = join(tmpRoot, 'project-with-ambient');
    await makeProjectAt(sourcePath, { 'marker.txt': 'kept' });
    // Ambient state that should NOT propagate into the staged copy.
    await mkdir(join(sourcePath, '.temp', 'modules', 'leftover'), {
      recursive: true,
    });
    await writeFile(
      join(sourcePath, '.temp', 'modules', 'leftover', 'noisy.txt'),
      'noise',
    );
    await mkdir(join(sourcePath, '.cards', 'modules', 'sibling'), {
      recursive: true,
    });
    await writeFile(
      join(sourcePath, '.cards', 'modules', 'sibling', 'cardsConfig.json'),
      '{}',
    );

    const returnedPath = await layer.fetch(
      { location: `file:${sourcePath}`, remoteUrl: `file:${sourcePath}` },
      destRoot,
      'my-mod',
    );

    // Resources came over.
    const stagedResources = new ProjectPaths(returnedPath).resourcesFolder;
    expect(existsSync(join(stagedResources, 'marker.txt'))).toBe(true);
    // Ambient siblings did not.
    expect(existsSync(join(returnedPath, '.temp'))).toBe(false);
    expect(
      existsSync(join(new ProjectPaths(returnedPath).modulesFolder, 'sibling')),
    ).toBe(false);
  });

  it('fetch on a bare path stages the resources subfolder', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'bare-dest');
    await mkdir(destRoot, { recursive: true });

    const sourcePath = join(tmpRoot, 'bare-source-tree');
    await makeProjectAt(sourcePath, { 'marker.txt': 'bare' });

    const returnedPath = await layer.fetch(
      { location: sourcePath, remoteUrl: sourcePath },
      destRoot,
      'my-mod',
    );

    expect(returnedPath).toBe(join(destRoot, 'my-mod'));
    const stagedResources = new ProjectPaths(returnedPath).resourcesFolder;
    expect(await readFile(join(stagedResources, 'marker.txt'), 'utf8')).toBe(
      'bare',
    );
  });

  it('fetch overwrites a stale staging directory from a previous run', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'restage-dest');
    await mkdir(destRoot, { recursive: true });

    // Pre-existing stale staging tree under destRoot/my-mod.
    const stalePath = join(destRoot, 'my-mod');
    const staleResources = new ProjectPaths(stalePath).resourcesFolder;
    await mkdir(staleResources, { recursive: true });
    await writeFile(join(staleResources, 'stale.txt'), 'stale');

    const sourcePath = join(tmpRoot, 'fresh-source');
    await makeProjectAt(sourcePath, { 'fresh.txt': 'fresh' });

    const returnedPath = await layer.fetch(
      { location: `file:${sourcePath}`, remoteUrl: `file:${sourcePath}` },
      destRoot,
      'my-mod',
    );

    expect(returnedPath).toBe(stalePath);
    const stagedResources = new ProjectPaths(returnedPath).resourcesFolder;
    expect(existsSync(join(stagedResources, 'fresh.txt'))).toBe(true);
    expect(existsSync(join(stagedResources, 'stale.txt'))).toBe(false);
  });

  it.skipIf(!canSymlink).each([
    ['file', 'secret.txt', 'leak.txt'],
    ['directory', 'secret-dir', 'leak-dir'],
  ])(
    'fetch rejects a source whose resources hold a symlink to a %s, copying nothing',
    async (kind, targetName, linkName) => {
      const layer: SourceLayer = new FileSourceLayer();
      const destRoot = join(tmpRoot, 'symlink-dest');
      await mkdir(destRoot, { recursive: true });
      const target = join(tmpRoot, targetName);
      if (kind === 'directory') {
        await mkdir(target);
        await writeFile(join(target, 'inner.txt'), 'outside');
      } else {
        await writeFile(target, 'outside');
      }

      const sourcePath = join(tmpRoot, 'symlink-source');
      await makeProjectAt(sourcePath, { 'calculations/a.lp': 'kept' });
      const sourceResources = new ProjectPaths(sourcePath).resourcesFolder;
      await symlink(target, join(sourceResources, 'calculations', linkName));

      await expect(
        layer.fetch(
          { location: `file:${sourcePath}`, remoteUrl: `file:${sourcePath}` },
          destRoot,
          'my-mod',
        ),
      ).rejects.toThrow(/symbolic link/);

      const stagedResources = new ProjectPaths(join(destRoot, 'my-mod'))
        .resourcesFolder;
      expect(await readdir(stagedResources, { recursive: true })).toEqual([]);
    },
  );

  describe
    .skipIf(!canSymlink)
    .each([
      ['.cards'],
      ['.cards/local'],
      ['.cards/local/cardsConfig.json'],
      ['.cards/local/migrations'],
    ])('a source whose %s is a symlink', (linked) => {
    let sourcePath: string;
    let link: string;

    beforeEach(async () => {
      const elsewhere = join(tmpRoot, 'elsewhere');
      await makeProjectAt(elsewhere, {
        'cardsConfig.json': '{"cardKeyPrefix":"leak","name":"leak"}',
        'marker.txt': 'outside',
        'migrations/marker.txt': 'outside',
      });
      sourcePath = join(tmpRoot, 'linked-source');
      link = join(sourcePath, ...linked.split('/'));
      await mkdir(dirname(link), { recursive: true });
      await symlink(join(elsewhere, ...linked.split('/')), link);
    });

    it('is rejected by fetch, copying nothing', async () => {
      const destRoot = join(tmpRoot, 'linked-dest');
      await mkdir(destRoot, { recursive: true });

      await expect(
        new FileSourceLayer().fetch(
          { location: `file:${sourcePath}`, remoteUrl: `file:${sourcePath}` },
          destRoot,
          'my-mod',
        ),
      ).rejects.toThrow(`Cannot read '${link}': it is a symbolic link`);
      expect(existsSync(join(destRoot, 'my-mod'))).toBe(false);
    });

    it('is rejected by readMetadata', async () => {
      await expect(
        new FileSourceLayer().readMetadata({
          location: `file:${sourcePath}`,
          private: false,
        }),
      ).rejects.toThrow(`Cannot read '${link}': it is a symbolic link`);
    });
  });

  it('fetch on a missing file: source throws a descriptive error', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'missing-dest');
    await mkdir(destRoot, { recursive: true });

    const missing = join(tmpRoot, 'does-not-exist');
    await expect(
      layer.fetch(
        { location: `file:${missing}`, remoteUrl: `file:${missing}` },
        destRoot,
        'my-mod',
      ),
    ).rejects.toThrow(/cannot find workspace/);
  });

  it('fetch on a file: source with an invalid folder name throws', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'invalid-dest');
    await mkdir(destRoot, { recursive: true });

    await expect(
      layer.fetch(
        { location: 'file:.', remoteUrl: 'file:.' },
        destRoot,
        'my-mod',
      ),
    ).rejects.toThrow(/folder name is invalid/);
  });

  it('fetch on a missing bare path throws a descriptive error', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const destRoot = join(tmpRoot, 'missing-bare-dest');
    await mkdir(destRoot, { recursive: true });

    const missing = join(tmpRoot, 'no-such-bare');
    await expect(
      layer.fetch(
        { location: missing, remoteUrl: missing },
        destRoot,
        'my-mod',
      ),
    ).rejects.toThrow(/cannot find workspace/);
  });

  it('fetch refuses a name outside the destination folder before removing anything', async () => {
    const layer: SourceLayer = new FileSourceLayer();
    const sourcePath = join(tmpRoot, 'source-tree');
    await makeProjectAt(sourcePath, { 'marker.txt': 'hello' });
    const keep = join(tmpRoot, 'evil', 'keep.txt');
    await mkdir(join(tmpRoot, 'evil'), { recursive: true });
    await writeFile(keep, 'keep');

    await expect(
      layer.fetch(
        { location: sourcePath, remoteUrl: sourcePath },
        join(tmpRoot, 'dest'),
        '../evil',
      ),
    ).rejects.toThrow('is not a valid folder name inside');
    expect(existsSync(keep)).toBe(true);
  });
});
