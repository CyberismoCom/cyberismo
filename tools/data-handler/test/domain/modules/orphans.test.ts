// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { cleanOrphans } from '../../../src/domain/modules/orphans.js';
import { makeProjectStub } from '../../helpers/module-fixtures.js';
import type { ModuleSetting, ModuleSettingOptions } from '@cyberismo/model';
import type { ModuleInstallation } from '../../../src/domain/resources/changes/replay/module-types.js';

interface ChildDep {
  name: string;
  location?: string;
  version?: string;
}

function makeProject(basePath: string, modules: ModuleSetting[]) {
  return makeProjectStub({ basePath, modules });
}

async function installModule(
  basePath: string,
  name: string,
  children: ChildDep[],
  extra: Partial<ModuleSettingOptions> = {},
) {
  const dir = join(basePath, '.cards', 'modules', name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'cardsConfig.json'),
    JSON.stringify({
      cardKeyPrefix: name,
      name,
      version: extra.version ?? '1.0.0',
      modules: children.map((c) => ({
        name: c.name,
        location: c.location ?? `https://example.com/${c.name}.git`,
        ...(c.version ? { version: c.version } : {}),
      })),
    }),
  );
}

describe('modules/orphans', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'modules-orphans-test-'));
    await mkdir(join(projectDir, '.cards', 'local'), { recursive: true });
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  it('returns 0 and touches nothing when every installation is referenced', async () => {
    await installModule(projectDir, 'aaa', [{ name: 'bbb' }]);
    await installModule(projectDir, 'bbb', [{ name: 'ccc' }]);
    await installModule(projectDir, 'ccc', []);

    const { checkout, refreshAfterModuleChange } = makeProject(projectDir, [
      { name: 'aaa', location: 'https://example.com/aaa.git' },
    ]);

    const removed = await cleanOrphans(checkout);
    expect(removed).toBe(0);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'aaa'))).toBe(true);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'bbb'))).toBe(true);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'ccc'))).toBe(true);
    // No deletions => no cache invalidation.
    expect(refreshAfterModuleChange).not.toHaveBeenCalled();
  });

  it('cascades A → B → C removal when A is no longer declared', async () => {
    await installModule(projectDir, 'aaa', [{ name: 'bbb' }]);
    await installModule(projectDir, 'bbb', [{ name: 'ccc' }]);
    await installModule(projectDir, 'ccc', []);

    const { checkout, refreshAfterModuleChange } = makeProject(projectDir, []);

    const removed = await cleanOrphans(checkout);
    expect(removed).toBe(3);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'aaa'))).toBe(
      false,
    );
    expect(existsSync(join(projectDir, '.cards', 'modules', 'bbb'))).toBe(
      false,
    );
    expect(existsSync(join(projectDir, '.cards', 'modules', 'ccc'))).toBe(
      false,
    );
    expect(refreshAfterModuleChange).toHaveBeenCalledTimes(1);
  });

  it('removes untracked installations nobody references', async () => {
    // Project only declares A. A declares no children. B and C exist
    // but nothing reaches them — they are orphaned.
    await installModule(projectDir, 'aaa', []);
    await installModule(projectDir, 'bbb', []);
    await installModule(projectDir, 'ccc', []);

    const { checkout } = makeProject(projectDir, [
      { name: 'aaa', location: 'https://example.com/aaa.git' },
    ]);

    const removed = await cleanOrphans(checkout);
    expect(removed).toBe(2);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'aaa'))).toBe(true);
    expect(existsSync(join(projectDir, '.cards', 'modules', 'bbb'))).toBe(
      false,
    );
    expect(existsSync(join(projectDir, '.cards', 'modules', 'ccc'))).toBe(
      false,
    );
  });

  it('invokes onRemove exactly once per removed installation', async () => {
    await installModule(projectDir, 'aaa', [{ name: 'bbb' }]);
    await installModule(projectDir, 'bbb', []);

    const { checkout } = makeProject(projectDir, []);
    const removed: ModuleInstallation[] = [];

    const count = await cleanOrphans(checkout, {
      onRemove: (installation) => removed.push(installation),
    });

    expect(count).toBe(2);
    expect(removed.map((i) => i.name).sort()).toEqual(['aaa', 'bbb']);
  });

  it('does not mutate the persisted top-level declarations', async () => {
    // cleanOrphans is file-system-only; configuration.modules stays
    // exactly what the caller passed in.
    await installModule(projectDir, 'aaa', []);
    await installModule(projectDir, 'ghost', []);

    const declarations: ModuleSetting[] = [
      { name: 'aaa', location: 'https://example.com/aaa.git' },
    ];
    const { checkout } = makeProject(projectDir, declarations);

    const removed = await cleanOrphans(checkout);
    expect(removed).toBe(1);
    expect(declarations).toEqual([
      { name: 'aaa', location: 'https://example.com/aaa.git' },
    ]);
  });
});
