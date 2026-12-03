// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { applyModules } from '../../../src/domain/modules/applier.js';
import type { ResolvedModule } from '../../../src/domain/resources/changes/replay/module-types.js';
import { ProjectPaths } from '../../../src/infra/paths/project-paths.js';
import {
  toVersion,
  toVersionRange,
} from '../../../src/shared/utils/version.js';
import { makeProjectStub } from '../../helpers/module-fixtures.js';

/**
 * Write `files` under `tempDir/<name>/.cards/<prefix>/` and return the
 * absolute root, suitable for use as `ResolvedModule.stagedPath`.
 *
 * A real staged tree always carries a `cardsConfig.json` — the resolver reads
 * it to discover the module's prefix and version — so one is supplied unless
 * the test writes its own.
 */
async function stage(
  tempDir: string,
  name: string,
  files: Record<string, string>,
): Promise<string> {
  const stagingRoot = join(tempDir, name);
  const resourcesFolder = new ProjectPaths(stagingRoot).resourcesFolder;
  await mkdir(resourcesFolder, { recursive: true });
  if (!('cardsConfig.json' in files)) {
    files = {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: name,
        name,
        modules: [],
      }),
      ...files,
    };
  }
  for (const [rel, content] of Object.entries(files)) {
    const full = join(resourcesFolder, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content);
  }
  return stagingRoot;
}

function buildResolved(
  name: string,
  location: string,
  stagedPath: string,
  opts: {
    version?: string;
    range?: string;
    parent?: { project: string; name: string };
    privateSource?: boolean;
  } = {},
): ResolvedModule {
  return {
    declaration: {
      project: '/project',
      name,
      source: { location, private: opts.privateSource ?? false },
      versionRange: opts.range ? toVersionRange(opts.range) : undefined,
      parent: opts.parent,
    },
    ref: opts.version ? `v${opts.version}` : undefined,
    remoteUrl: location,
    version: opts.version ? toVersion(opts.version) : undefined,
    stagedPath,
  };
}

describe('modules/applier', () => {
  let projectDir: string;
  let tempDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'modules-applier-project-'));
    tempDir = await mkdtemp(join(tmpdir(), 'modules-applier-temp-'));
    await mkdir(join(projectDir, '.cards', 'local'), { recursive: true });
    await writeFile(
      join(projectDir, '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ cardKeyPrefix: 'root', name: 'root', modules: [] }),
    );
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
    await rm(tempDir, { recursive: true, force: true });
  });

  it('refuses a staged tree whose prefix disagrees with the declared name', async () => {
    // A module's prefix is its identity, so a changed prefix means a
    // different module — not something an update can carry across.
    const stagedPath = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'renamed',
        name: 'A',
        version: '2.0.0',
        modules: [],
      }),
      'cardTypes/marker.json': '{"x":1}',
    });
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });

    const resolved = [
      buildResolved('A', 'https://example.com/A.git', stagedPath, {
        version: '2.0.0',
      }),
    ];

    await expect(applyModules(checkout, resolved, { tempDir })).rejects.toThrow(
      /Module 'A' now declares the prefix 'renamed'.*module remove A/s,
    );

    // Refused before any filesystem mutation.
    expect(existsSync(join(projectDir, '.cards', 'modules'))).toBe(false);
    expect(modules).toHaveLength(0);
  });

  it('copies staged files into .cards/modules/<name>/ and upserts the declaration (range, not tag)', async () => {
    const stagedPath = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        version: '1.2.3',
        modules: [],
      }),
      'cardTypes/marker.json': '{"x":1}',
    });
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });

    const resolved = [
      buildResolved('A', 'https://example.com/A.git', stagedPath, {
        version: '1.2.3',
        range: '^1.0.0',
      }),
    ];

    const applied = await applyModules(checkout, resolved, { tempDir });
    expect(applied).toEqual(['A']);

    const moduleDir = join(projectDir, '.cards', 'modules', 'A');
    expect(existsSync(moduleDir)).toBe(true);
    expect(existsSync(join(moduleDir, 'cardsConfig.json'))).toBe(true);
    expect(existsSync(join(moduleDir, 'cardTypes', 'marker.json'))).toBe(true);

    expect(modules).toHaveLength(1);
    const [persisted] = modules;
    expect(persisted.name).toBe('A');
    // Persisted version is the declared RANGE, not the resolved tag.
    expect(persisted.version).toBe(toVersionRange('^1.0.0'));
    expect(persisted.location).toBe('https://example.com/A.git');
  });

  it('writes backfilled declarations for roots that did not move', async () => {
    const stagedPath = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        version: '1.2.3',
        modules: [],
      }),
    });
    const { checkout, modules } = makeProjectStub({
      basePath: projectDir,
      modules: [{ name: 'H', location: 'https://example.com/H.git' }],
    });

    const resolved = [
      buildResolved('A', 'https://example.com/A.git', stagedPath, {
        version: '1.2.3',
        range: '^1.0.0',
      }),
    ];

    const applied = await applyModules(checkout, resolved, {
      tempDir,
      backfill: [
        {
          name: 'H',
          location: 'https://example.com/H.git',
          private: false,
          version: '1.x',
        },
      ],
    });

    // H is not installed by this apply — only its declaration is written.
    expect(applied).toEqual(['A']);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'H'))).toBe(false);
    expect(modules.find((m) => m.name === 'H')?.version).toBe('1.x');
  });

  it('does not persist a transitive declaration (parent defined)', async () => {
    const stagedA = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
    });
    const stagedB = await stage(tempDir, 'B', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'B',
        modules: [],
      }),
    });
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });

    const resolved = [
      buildResolved('A', 'https://example.com/A.git', stagedA, {
        range: '^1.0.0',
      }),
      buildResolved('B', 'https://example.com/B.git', stagedB, {
        range: '^1.0.0',
        parent: { project: '/project', name: 'A' },
      }),
    ];

    await applyModules(checkout, resolved, { tempDir });

    // Both folders installed.
    expect(existsSync(join(projectDir, '.cards', 'modules', 'A'))).toBe(true);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'B'))).toBe(true);
    // Only A is persisted as a top-level declaration.
    expect(modules.map((m) => m.name)).toEqual(['A']);
  });

  it('persists only successfully applied modules when applyOne throws mid-batch', async () => {
    const stagedA = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
    });
    // B's staging root has no resources folder, so copyDir will fail
    // with ENOENT during apply.
    const stagedB = join(tempDir, 'B');
    await mkdir(stagedB, { recursive: true });
    const stagedC = await stage(tempDir, 'C', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'C',
        modules: [],
      }),
    });
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });

    const resolved = [
      buildResolved('A', 'https://example.com/A.git', stagedA, {
        range: '^1.0.0',
      }),
      buildResolved('B', 'https://example.com/B.git', stagedB, {
        range: '^1.0.0',
      }),
      buildResolved('C', 'https://example.com/C.git', stagedC, {
        range: '^1.0.0',
      }),
    ];

    const applied = await applyModules(checkout, resolved, { tempDir });

    // The returned set names exactly the modules that landed.
    expect(applied).toEqual(['A', 'C']);

    // A and C landed on disk; B did not.
    expect(existsSync(join(projectDir, '.cards', 'modules', 'A'))).toBe(true);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'B'))).toBe(false);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'C'))).toBe(true);

    // Persisted declarations should match what is actually installed.
    expect(modules.map((m) => m.name).sort()).toEqual(['A', 'C']);
  });

  it('replaces a prior installation, removing files that the new version no longer ships', async () => {
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });

    // First install: ships an orphan file.
    const stagedV1 = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
      'cardTypes/orphan.json': '{"old":true}',
    });
    await applyModules(
      checkout,
      [
        buildResolved('A', 'https://example.com/A.git', stagedV1, {
          range: '^1.0.0',
        }),
      ],
      { tempDir },
    );

    expect(
      existsSync(
        join(projectDir, '.cards', 'modules', 'A', 'cardTypes', 'orphan.json'),
      ),
    ).toBe(true);

    // Re-install at a new version that no longer ships orphan.json.
    const stagedV2 = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
      'cardTypes/replacement.json': '{"new":true}',
    });
    await applyModules(
      checkout,
      [
        buildResolved('A', 'https://example.com/A.git', stagedV2, {
          range: '^2.0.0',
        }),
      ],
      { tempDir },
    );

    const moduleDir = join(projectDir, '.cards', 'modules', 'A');
    expect(existsSync(join(moduleDir, 'cardTypes', 'replacement.json'))).toBe(
      true,
    );
    expect(existsSync(join(moduleDir, 'cardTypes', 'orphan.json'))).toBe(false);

    // Persisted declaration was upserted, not duplicated.
    expect(modules).toHaveLength(1);
    expect(modules[0].name).toBe('A');
  });

  it('does not leave .removing-* directories behind on a successful re-install', async () => {
    const { checkout } = makeProjectStub({ basePath: projectDir });

    const stagedV1 = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
    });
    await applyModules(
      checkout,
      [buildResolved('A', 'https://example.com/A.git', stagedV1)],
      { tempDir },
    );

    const stagedV2 = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
    });
    await applyModules(
      checkout,
      [buildResolved('A', 'https://example.com/A.git', stagedV2)],
      { tempDir },
    );

    const modulesDir = join(projectDir, '.cards', 'modules');
    const entries = await import('node:fs/promises').then((fs) =>
      fs.readdir(modulesDir),
    );
    const trash = entries.filter((e) => e.includes('.removing-'));
    expect(trash).toEqual([]);
  });

  it('refreshes the module cache after install', async () => {
    const stagedA = await stage(tempDir, 'A', {
      'cardsConfig.json': JSON.stringify({
        cardKeyPrefix: 'A',
        name: 'A',
        modules: [],
      }),
    });
    const { checkout, refreshAfterModuleChange } = makeProjectStub({
      basePath: projectDir,
    });

    await applyModules(
      checkout,
      [
        buildResolved('A', 'https://example.com/A.git', stagedA, {
          range: '^1.0.0',
        }),
      ],
      { tempDir },
    );

    // refreshAfterModuleChange is a no-op spy whose only purpose is to
    // verify that the applier triggers a cache invalidation after install.
    // There is no observable project-state outcome to assert instead: the
    // stub's `modules` array is already populated by `upsertModule` before
    // the refresh fires, so checking `modules` would not distinguish "refresh
    // called" from "refresh not called".
    expect(refreshAfterModuleChange).toHaveBeenCalledTimes(1);
    // Sanity: the staged file really landed.
    const configContent = await readFile(
      join(projectDir, '.cards', 'modules', 'A', 'cardsConfig.json'),
      'utf-8',
    );
    expect(JSON.parse(configContent).cardKeyPrefix).toBe('A');
  });

  it('refuses to install a module outside the modules folder', async () => {
    const stagedPath = await stage(tempDir, 'evil', {});
    // Without a readable config the identity check steps aside, so the
    // name reaches the install step itself.
    await rm(
      join(new ProjectPaths(stagedPath).resourcesFolder, 'cardsConfig.json'),
    );
    const { checkout, modules } = makeProjectStub({ basePath: projectDir });
    const keep = join(projectDir, '.cards', 'evil', 'keep.txt');
    await mkdir(join(projectDir, '.cards', 'evil'), { recursive: true });
    await writeFile(keep, 'keep');

    const applied = await applyModules(
      checkout,
      [buildResolved('../evil', 'https://example.com/evil.git', stagedPath)],
      { tempDir },
    );

    expect(applied).toEqual([]);
    expect(await readFile(keep, 'utf-8')).toBe('keep');
    expect(modules).toHaveLength(0);
  });
});
