// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  declaredModules,
  installedModules,
  installedModulesWithSources,
} from '../../../src/domain/modules/inventory.js';
import { makeProjectStub } from '../../helpers/module-fixtures.js';
import type { ModuleSetting } from '@cyberismo/model';

function makeStub(basePath: string, modules: ModuleSetting[]) {
  return makeProjectStub({ basePath, modules }).checkout;
}

async function writeInstalledModule(
  projectPath: string,
  name: string,
  config: Record<string, unknown>,
): Promise<void> {
  const dir = join(projectPath, '.cards', 'modules', name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'cardsConfig.json'),
    JSON.stringify(config, null, 2),
  );
}

describe('modules/inventory', () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'modules-inventory-test-'));
    // Mandatory project bits so ProjectPaths resolves sensibly.
    await mkdir(join(projectDir, '.cards', 'local'), { recursive: true });
    await writeFile(
      join(projectDir, '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify({ cardKeyPrefix: 'root', name: 'root', modules: [] }),
    );
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  it('declared maps each project config entry to a ModuleDeclaration with parent=undefined', () => {
    const checkout = makeStub(projectDir, [
      {
        name: 'foo',
        location: 'https://example.com/foo.git',
        version: '^1.0.0',
      },
      {
        name: 'bar',
        location: 'file:/tmp/bar',
        private: true,
      },
    ]);

    const decls = declaredModules(checkout);

    expect(decls).toHaveLength(2);
    const byName = new Map(decls.map((d) => [d.name, d]));
    expect(byName.get('foo')).toMatchObject({
      project: projectDir,
      name: 'foo',
      source: { location: 'https://example.com/foo.git', private: false },
      versionRange: '^1.0.0',
      parent: undefined,
    });
    expect(byName.get('bar')).toMatchObject({
      project: projectDir,
      name: 'bar',
      source: { location: 'file:/tmp/bar', private: true },
      versionRange: undefined,
      parent: undefined,
    });
  });

  it('declared returns versionRange undefined for an invalid semver range', () => {
    const checkout = makeStub(projectDir, [
      {
        name: 'baz',
        location: 'https://example.com/baz.git',
        version: 'not-semver',
      },
    ]);

    const [decl] = declaredModules(checkout);
    expect(decl.versionRange).toBeUndefined();
    // Invalid range is warn-only; name/source still populate.
    expect(decl.name).toBe('baz');
  });

  it('installed returns [] when .cards/modules/ does not exist', async () => {
    const checkout = makeStub(projectDir, []);

    const installations = await installedModules(checkout);
    expect(installations).toEqual([]);
  });

  it('installed brands a valid version and attaches the declared source', async () => {
    const checkout = makeStub(projectDir, [
      {
        name: 'foo',
        location: 'https://example.com/foo.git',
        version: '^1.0.0',
      },
    ]);
    await writeInstalledModule(projectDir, 'foo', {
      cardKeyPrefix: 'foo',
      name: 'foo',
      version: '1.2.3',
      modules: [],
    });

    const installations = await installedModules(checkout);

    expect(installations).toHaveLength(1);
    const [foo] = installations;
    expect(foo.name).toBe('foo');
    expect(foo.version).toBe('1.2.3');
    expect(foo.source).toEqual({
      location: 'https://example.com/foo.git',
      private: false,
    });
    expect(foo.path).toBe(join(projectDir, '.cards', 'modules', 'foo'));
  });

  it('installed leaves version undefined when installation config has an invalid semver', async () => {
    const checkout = makeStub(projectDir, [
      {
        name: 'foo',
        location: 'https://example.com/foo.git',
      },
    ]);
    await writeInstalledModule(projectDir, 'foo', {
      cardKeyPrefix: 'foo',
      name: 'foo',
      version: 'not-semver',
    });

    const [foo] = await installedModules(checkout);
    expect(foo.name).toBe('foo');
    expect(foo.version).toBeUndefined();
  });

  it('installed skips a module folder with no readable cardsConfig.json', async () => {
    const checkout = makeStub(projectDir, []);
    // Folder exists but has no cardsConfig.json.
    await mkdir(join(projectDir, '.cards', 'modules', 'ghost'), {
      recursive: true,
    });

    const installations = await installedModules(checkout);
    expect(installations).toEqual([]);
  });

  it('withSources recovers a transitive location from an installed parent declaration', async () => {
    // Project declares only "parent"; "child" was installed transitively.
    const checkout = makeStub(projectDir, [
      { name: 'parent', location: 'https://example.com/parent.git' },
    ]);
    await writeInstalledModule(projectDir, 'parent', {
      cardKeyPrefix: 'parent',
      name: 'parent',
      version: '1.0.0',
      modules: [{ name: 'child', location: 'https://example.com/child.git' }],
    });
    await writeInstalledModule(projectDir, 'child', {
      cardKeyPrefix: 'child',
      name: 'child',
      version: '2.0.0',
      modules: [],
    });

    const installations = await installedModulesWithSources(checkout);

    const child = installations.find((i) => i.name === 'child');
    expect(child?.source).toEqual({
      location: 'https://example.com/child.git',
      private: false,
    });
    const parent = installations.find((i) => i.name === 'parent');
    expect(parent?.source.location).toBe('https://example.com/parent.git');
  });

  it('withSources keeps an empty location when no installed module declares the dependency', async () => {
    const checkout = makeStub(projectDir, [
      { name: 'parent', location: 'https://example.com/parent.git' },
    ]);
    await writeInstalledModule(projectDir, 'parent', {
      cardKeyPrefix: 'parent',
      name: 'parent',
      version: '1.0.0',
      modules: [],
    });
    // Orphaned transitive: nothing declares it anywhere.
    await writeInstalledModule(projectDir, 'stray', {
      cardKeyPrefix: 'stray',
      name: 'stray',
      version: '3.0.0',
    });

    const installations = await installedModulesWithSources(checkout);

    const stray = installations.find((i) => i.name === 'stray');
    expect(stray?.source.location).toBe('');
  });

  it('withSources lets a project declaration win over a module declaration', async () => {
    // "child" is declared by the project AND by parent's config, with
    // different locations; the project's location must win.
    const checkout = makeStub(projectDir, [
      { name: 'parent', location: 'https://example.com/parent.git' },
      { name: 'child', location: 'https://example.com/child-project.git' },
    ]);
    await writeInstalledModule(projectDir, 'parent', {
      cardKeyPrefix: 'parent',
      name: 'parent',
      version: '1.0.0',
      modules: [
        { name: 'child', location: 'https://example.com/child-module.git' },
      ],
    });
    await writeInstalledModule(projectDir, 'child', {
      cardKeyPrefix: 'child',
      name: 'child',
      version: '2.0.0',
      modules: [],
    });

    const installations = await installedModulesWithSources(checkout);

    const child = installations.find((i) => i.name === 'child');
    expect(child?.source.location).toBe(
      'https://example.com/child-project.git',
    );
  });

  it('withSources refuses a module dependency declaration without a location', async () => {
    const checkout = makeStub(projectDir, [
      { name: 'parent', location: 'https://example.com/parent.git' },
    ]);
    await writeInstalledModule(projectDir, 'parent', {
      cardKeyPrefix: 'parent',
      name: 'parent',
      version: '1.0.0',
      modules: [{ name: 'child' }],
    });
    await writeInstalledModule(projectDir, 'child', {
      cardKeyPrefix: 'child',
      name: 'child',
      version: '2.0.0',
    });

    await expect(installedModulesWithSources(checkout)).rejects.toThrow(
      /Invalid configuration '.*parent.cardsConfig\.json': modules\.0\.location/,
    );
  });

  it.each([
    ['a numeric version', { version: 1 }, /version/],
    ['a module entry that is not an object', { modules: [null] }, /modules\.0/],
    [
      'a dependency name with a traversal',
      { modules: [{ name: '../evil', location: 'x' }] },
      /modules\.0\.name/,
    ],
  ])(
    'installed refuses an installation config with %s, naming the file',
    async (_, override, issue) => {
      const checkout = makeStub(projectDir, []);
      await writeInstalledModule(projectDir, 'foo', {
        cardKeyPrefix: 'foo',
        name: 'foo',
        ...override,
      });

      await expect(installedModules(checkout)).rejects.toThrow(
        /Invalid configuration '.*foo.cardsConfig\.json'/,
      );
      await expect(installedModules(checkout)).rejects.toThrow(issue);
    },
  );

  it('installed flags an untracked installation with an empty source.location', async () => {
    // No declaration for "trans" — it was pulled in by another installation.
    const checkout = makeStub(projectDir, []);
    await writeInstalledModule(projectDir, 'trans', {
      cardKeyPrefix: 'trans',
      name: 'trans',
      version: '1.0.0',
    });

    const installations = await installedModules(checkout);
    expect(installations).toHaveLength(1);
    expect(installations[0].source.location).toBe('');
    expect(installations[0].version).toBe('1.0.0');
  });
});
