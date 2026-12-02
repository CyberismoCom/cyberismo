// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, describe, beforeAll, afterAll, beforeEach } from 'vitest';

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve as pathResolve } from 'node:path';
import { simpleGit } from 'simple-git';

import { copyDir } from '../../../../src/shared/utils/file-utils.js';
import { getTestProject } from '../../../helpers/test-utils.js';
import { InMemorySource, type FakeModuleConfig } from '../in-memory-source.js';
import {
  resolve,
  resolveForApply,
} from '../../../../src/domain/modules/resolve/solver.js';
import { conflictReason } from '../../../../src/domain/modules/resolve/format.js';
import { GitSourceLayer } from '../../../../src/infra/modules/source-git.js';
import type { FetchTarget } from '../../../../src/infra/modules/source.js';
import type {
  Version,
  VersionRange,
} from '../../../../src/shared/utils/version.js';
import type { ModuleSetting, Source } from '@cyberismo/model';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-resolve-solver-tests');
const minimalPath = join(testDir, 'valid/minimal');

function buildProjectWithModules(modules: ModuleSetting[]) {
  const checkout = getTestProject(minimalPath);
  checkout.configuration.modules.splice(
    0,
    checkout.configuration.modules.length,
    ...modules,
  );
  return checkout;
}

async function installModule(
  checkout: ReturnType<typeof getTestProject>,
  m: {
    name: string;
    version: string;
    modules?: Array<{ name: string; location: string; version?: string }>;
    seals?: Array<[string, string]>;
  },
) {
  const dir = join(checkout.paths.modulesFolder, m.name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'cardsConfig.json'),
    JSON.stringify({
      name: m.name,
      cardKeyPrefix: m.name,
      version: m.version,
      modules: m.modules ?? [],
    }),
  );
  if (m.seals?.length) {
    await mkdir(join(dir, 'migrations'), { recursive: true });
    for (const [f, t] of m.seals) {
      await writeFile(
        join(dir, 'migrations', `migrationLog_${f}_${t}.jsonl`),
        '',
      );
    }
  }
}

/**
 * Roots A and C both pinned `^1.0.0`; installed A 1.6.0 (B>=1.3.0) and
 * C 1.2.0 (B~1.3.0) over B 1.3.0. A 1.8.0 needs B>=1.4.0, and the only C
 * that tolerates B 1.4.0 is 2.0.0 — outside C's own pin. Every move is
 * sealed, so replayability never prunes: whatever the engine refuses here,
 * it refuses on the pin.
 */
async function buildOutOfPinFixture() {
  const checkout = buildProjectWithModules([
    {
      name: 'A',
      location: 'https://x/A.git',
      version: '^1.0.0',
      private: false,
    },
    {
      name: 'C',
      location: 'https://x/C.git',
      version: '^1.0.0',
      private: false,
    },
  ]);
  await installModule(checkout, {
    name: 'A',
    version: '1.6.0',
    modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
  });
  await installModule(checkout, {
    name: 'C',
    version: '1.2.0',
    modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
  });
  await installModule(checkout, { name: 'B', version: '1.3.0' });

  const configs = new Map<string, FakeModuleConfig>([
    [
      'https://x/A.git@v1.8.0',
      {
        cardKeyPrefix: 'A',
        name: 'A',
        version: '1.8.0',
        modules: [
          { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
        ],
      },
    ],
    [
      'https://x/C.git@v2.0.0',
      {
        cardKeyPrefix: 'C',
        name: 'C',
        version: '2.0.0',
        modules: [
          { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
        ],
      },
    ],
    [
      'https://x/B.git@v1.4.0',
      {
        cardKeyPrefix: 'B',
        name: 'B',
        version: '1.4.0',
        modules: [],
      },
    ],
  ]);
  const available = new Map([
    ['https://x/A.git', ['1.8.0', '1.6.0']],
    ['https://x/C.git', ['2.0.0', '1.2.0']],
    ['https://x/B.git', ['1.4.0', '1.3.0']],
  ]);
  const seals = new Map<string, Array<[string, string]>>([
    ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
    ['https://x/C.git@v2.0.0', [['1.2.0', '2.0.0']]],
    ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
  ]);
  return {
    checkout,
    source: new InMemorySource(configs, available, new Map(), seals),
  };
}

describe('resolve solver', () => {
  beforeAll(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir(join(baseDir, '../../../test-data'), testDir);
  });

  afterAll(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    rmSync(minimalPath, { recursive: true, force: true });
    await copyDir(
      join(baseDir, '../../../test-data/valid/minimal'),
      minimalPath,
    );
  });

  it('verify: no changes when the installed set is coherent', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const source = new InMemorySource(new Map(), new Map());
    const result = await resolve(
      checkout,
      { kind: 'verify' },
      { sourceLayer: source, tempDir: testDir },
    );

    expect(result).toEqual({ ok: true, changes: [] });
  });

  it('update A to 1.8 forces B→1.4 and backtracks C 1.2→1.3', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/C.git@v1.3.0',
        {
          cardKeyPrefix: 'C',
          name: 'C',
          version: '1.3.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v1.4.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.4.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/C.git', ['1.3.0', '1.2.0']],
      ['https://x/B.git', ['1.4.0', '1.3.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/C.git@v1.3.0', [['1.2.0', '1.3.0']]],
      ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      Object.fromEntries(result.changes.map((c) => [c.module, c.to])),
    ).toEqual({ A: '1.8.0', B: '1.4.0', C: '1.3.0' });
  });

  it('a forced bystander moves the smallest step that works', async () => {
    // Both C 1.3.0 and C 1.5.0 tolerate B 1.4.0 and sit inside C's own pin, so
    // the cascade has a choice. It has to take 1.3.0 — the least disturbance to
    // a module the user never asked to move.
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/C.git@v1.3.0',
        {
          cardKeyPrefix: 'C',
          name: 'C',
          version: '1.3.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/C.git@v1.5.0',
        {
          cardKeyPrefix: 'C',
          name: 'C',
          version: '1.5.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v1.4.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.4.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/C.git', ['1.5.0', '1.3.0', '1.2.0']],
      ['https://x/B.git', ['1.4.0', '1.3.0']],
    ]);
    // 1.5.0 is sealed too, so it stays a genuine alternative: nothing but the
    // smallest-step preference keeps the plan off it.
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/C.git@v1.3.0', [['1.2.0', '1.3.0']]],
      ['https://x/C.git@v1.5.0', [['1.2.0', '1.5.0']]],
      ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      Object.fromEntries(result.changes.map((c) => [c.module, c.to])),
    ).toEqual({ A: '1.8.0', B: '1.4.0', C: '1.3.0' });
  });

  it('unsatisfiable update reports a conflict naming the culprits', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=2.0.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v2.0.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '2.0.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/C.git', ['1.2.0']],
      ['https://x/B.git', ['2.0.0', '1.3.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/B.git@v2.0.0', [['1.3.0', '2.0.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const bConflict = result.conflicts.find((c) => c.module === 'B');
    expect(bConflict).toBeDefined();
    const froms = new Set(bConflict!.demands.map((d) => d.from));
    expect(froms.has('A')).toBe(true);
    expect(froms.has('C')).toBe(true);
    // Nothing here is fixable from the project config — no C exists that would
    // satisfy B — so no pin is reported, and the frames A and C failed on
    // while backtracking carry nothing and are dropped.
    expect(result.conflicts.map((c) => c.module)).toEqual(['B']);
  });

  it('surgical update refuses to push a bystander past its own declared pin', async () => {
    // The engine must not take C's out-of-pin escape hatch to dodge the
    // conflict: a bystander's own pin is a hard constraint, so this reports
    // the same B conflict as the unsatisfiable case rather than moving C.
    const { checkout, source } = await buildOutOfPinFixture();

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const bConflict = result.conflicts.find((c) => c.module === 'B');
    expect(bConflict).toBeDefined();
    const froms = new Set(bConflict!.demands.map((d) => d.from));
    expect(froms.has('A')).toBe(true);
    expect(froms.has('C')).toBe(true);
    // Unlike the unsatisfiable case this one IS fixable from the project
    // config, so the refusal has to say which pin to widen and to what.
    expect(result.conflicts.find((c) => c.module === 'C')?.pinned).toEqual({
      range: '^1.0.0',
    });
  });

  it('update reports no reachable update when the only path breaks a pin', async () => {
    // A 1.8.0 satisfies A's own ^1.0.0, but reaching it needs C past its
    // pin. The engine backtracks to A's installed 1.6.0 and succeeds with an
    // empty plan, which a dry run renders as up-to-date — the pin that
    // held A back is not reported anywhere.
    const { checkout, source } = await buildOutOfPinFixture();

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A' },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changes).toEqual([]);
  });

  it('fresh import refuses to push a bystander past its own declared pin', async () => {
    // Importing D drags B to >=1.4.0. The only C that tolerates that is
    // 2.0.0, outside C's declared ^1.0.0, so the import must fail rather
    // than silently re-pinning a module the user never mentioned.
    const checkout = buildProjectWithModules([
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/D.git@v1.0.0',
        {
          cardKeyPrefix: 'D',
          name: 'D',
          version: '1.0.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/C.git@v2.0.0',
        {
          cardKeyPrefix: 'C',
          name: 'C',
          version: '2.0.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v1.4.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.4.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/D.git', ['1.0.0']],
      ['https://x/C.git', ['2.0.0', '1.2.0']],
      ['https://x/B.git', ['1.4.0', '1.3.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/C.git@v2.0.0', [['1.2.0', '2.0.0']]],
      ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      {
        kind: 'add',
        name: 'D',
        source: { location: 'https://x/D.git', private: false },
        range: undefined,
      },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const bConflict = result.conflicts.find((c) => c.module === 'B');
    expect(bConflict).toBeDefined();
    const froms = new Set(bConflict!.demands.map((d) => d.from));
    expect(froms.has('D')).toBe(true);
    expect(froms.has('C')).toBe(true);
    expect(result.conflicts.find((c) => c.module === 'C')?.pinned).toEqual({
      range: '^1.0.0',
    });
  });

  it('replayability prune blocks a non-linear upgrade', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.5.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v1.5.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.5.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/B.git', ['1.5.0', '1.3.0']],
    ]);
    // Gap: nothing covers 1.3→1.4, so computeChain(target, 1.3, 1.5) throws.
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/B.git@v1.5.0', [['1.4.0', '1.5.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The refusal names the replay gap instead of a generic no-version.
    const bConflict = result.conflicts.find((c) => c.module === 'B');
    expect(bConflict?.nonReplayable).toEqual({ from: '1.3.0', to: '1.5.0' });
  });

  it('update to an explicit version without a replay path names the gap', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, { name: 'A', version: '1.6.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([['https://x/A.git', ['1.8.0', '1.6.0']]]);
    // No seals anywhere: the 1.6.0 → 1.8.0 move cannot be replayed.
    const source = new InMemorySource(configs, available);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.conflicts).toEqual([
      {
        module: 'A',
        demands: [],
        nonReplayable: { from: '1.6.0', to: '1.8.0' },
      },
    ]);
  });

  it('add: fresh import seeds a new root and installs its transitive closure', async () => {
    const checkout = buildProjectWithModules([]);

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.0.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.0.0',
          modules: [
            { name: 'D', location: 'https://x/D.git', version: '>=1.0.0' },
          ],
        },
      ],
      [
        'https://x/D.git@v1.0.0',
        {
          cardKeyPrefix: 'D',
          name: 'D',
          version: '1.0.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.0.0']],
      ['https://x/D.git', ['1.0.0']],
    ]);
    const source = new InMemorySource(configs, available, new Map(), new Map());

    const result = await resolve(
      checkout,
      {
        kind: 'add',
        name: 'A',
        source: { location: 'https://x/A.git', private: false },
        range: undefined,
      },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byModule = new Map(result.changes.map((c) => [c.module, c]));
    expect(byModule.get('A')).toMatchObject({
      to: '1.0.0',
      from: null,
      replay: [],
    });
    expect(byModule.get('D')).toMatchObject({
      to: '1.0.0',
      from: null,
      replay: [],
    });
  });

  it('updateAll floats a transitive dep to newest even when its root stays put', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.0.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '^1.0.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.0.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/B.git@v1.2.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.2.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.0.0']],
      ['https://x/B.git', ['1.2.0', '1.0.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/B.git@v1.2.0', [['1.0.0', '1.2.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'updateAll' },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const b = result.changes.find((c) => c.module === 'B');
    expect(b).toMatchObject({ from: '1.0.0', to: '1.2.0' });
  });

  it('resolveForApply builds ResolvedModule[] for the moved cascade', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/C.git@v1.3.0',
        {
          cardKeyPrefix: 'C',
          name: 'C',
          version: '1.3.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=1.4.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v1.4.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '1.4.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/C.git', ['1.3.0', '1.2.0']],
      ['https://x/B.git', ['1.4.0', '1.3.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/C.git@v1.3.0', [['1.2.0', '1.3.0']]],
      ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const { plan, resolved } = await resolveForApply(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: join(testDir, 'apply-fetch') },
    );

    expect(plan.ok).toBe(true);
    expect(resolved.map((r) => r.declaration.name).sort()).toEqual([
      'A',
      'B',
      'C',
    ]);

    const byName = new Map(resolved.map((r) => [r.declaration.name, r]));

    const a = byName.get('A')!;
    expect(a.declaration.parent).toBeUndefined();
    expect(a.declaration.versionRange).toBe('^1.0.0');
    expect(a.version).toBe('1.8.0');
    expect(a.ref).toBe('v1.8.0');

    const c = byName.get('C')!;
    expect(c.declaration.parent).toBeUndefined();
    expect(c.declaration.versionRange).toBe('^1.0.0');
    expect(c.version).toBe('1.3.0');
    expect(c.ref).toBe('v1.3.0');

    const b = byName.get('B')!;
    expect(b.declaration.parent).toBeDefined();
    expect(b.declaration.parent!.name).toMatch(/^(A|C)$/);
    expect(b.declaration.versionRange).toBeUndefined();
    expect(b.version).toBe('1.4.0');
    expect(b.ref).toBe('v1.4.0');

    for (const entry of resolved) {
      expect(
        existsSync(
          join(entry.stagedPath, '.cards', 'local', 'cardsConfig.json'),
        ),
      ).toBe(true);
    }
  });

  it('unversioned: fresh add of a file source installs as-is (to:null)', async () => {
    const checkout = buildProjectWithModules([]);

    // file: location ⇒ supportsVersioning false ⇒ no available versions ⇒
    // unversioned. The fake reads readMetadata(source, null) from the bare key.
    const configs = new Map<string, FakeModuleConfig>([
      ['file:/m/F', { cardKeyPrefix: 'F', name: 'F', modules: [] }],
    ]);
    const source = new InMemorySource(configs, new Map(), new Map(), new Map());

    const result = await resolve(
      checkout,
      {
        kind: 'add',
        name: 'F',
        source: { location: 'file:/m/F', private: false },
        range: undefined,
      },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const f = result.changes.find((c) => c.module === 'F');
    expect(f).toMatchObject({ module: 'F', from: null, to: null, replay: [] });
  });

  it('unversioned: fresh add pulls an unversioned transitive', async () => {
    const checkout = buildProjectWithModules([]);

    const configs = new Map<string, FakeModuleConfig>([
      [
        'file:/m/F',
        {
          cardKeyPrefix: 'F',
          name: 'F',
          modules: [{ name: 'G', location: 'file:/m/G', private: false }],
        },
      ],
      ['file:/m/G', { cardKeyPrefix: 'G', name: 'G', modules: [] }],
    ]);
    const source = new InMemorySource(configs, new Map(), new Map(), new Map());

    const result = await resolve(
      checkout,
      {
        kind: 'add',
        name: 'F',
        source: { location: 'file:/m/F', private: false },
        range: undefined,
      },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byModule = new Map(result.changes.map((c) => [c.module, c]));
    expect(byModule.get('F')).toMatchObject({ from: null, to: null });
    expect(byModule.get('G')).toMatchObject({ from: null, to: null });
  });

  it('unversioned: a versioned root updates while its unversioned dep stays put', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.0.0',
      modules: [{ name: 'F', location: 'file:/m/F' }],
    });
    // Installed unversioned file module (no version in its config).
    {
      const dir = join(checkout.paths.modulesFolder, 'F');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'cardsConfig.json'),
        JSON.stringify({ name: 'F', cardKeyPrefix: 'F', modules: [] }),
      );
    }

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.1.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.1.0',
          modules: [{ name: 'F', location: 'file:/m/F', private: false }],
        },
      ],
      ['file:/m/F', { cardKeyPrefix: 'F', name: 'F', modules: [] }],
    ]);
    const available = new Map([['https://x/A.git', ['1.1.0', '1.0.0']]]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.1.0', [['1.0.0', '1.1.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const result = await resolve(
      checkout,
      { kind: 'update', module: 'A' },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const a = result.changes.find((c) => c.module === 'A');
    expect(a).toMatchObject({ from: '1.0.0', to: '1.1.0' });
    expect(a!.replay).not.toEqual([]);
    // F is already installed and unchanged ⇒ no change emitted, and no conflict.
    expect(result.changes.find((c) => c.module === 'F')).toBeUndefined();
  });

  it('resolveForApply: a fresh unversioned add stages with no ref/version', async () => {
    const checkout = buildProjectWithModules([]);

    const configs = new Map<string, FakeModuleConfig>([
      ['file:/m/F', { cardKeyPrefix: 'F', name: 'F', modules: [] }],
    ]);
    const source = new InMemorySource(configs, new Map(), new Map(), new Map());

    const { plan, resolved } = await resolveForApply(
      checkout,
      {
        kind: 'add',
        name: 'F',
        source: { location: 'file:/m/F', private: false },
        range: undefined,
      },
      { sourceLayer: source, tempDir: join(testDir, 'apply-unversioned') },
    );
    expect(plan.ok).toBe(true);
    const f = resolved.find((r) => r.declaration.name === 'F');
    expect(f).toBeDefined();
    expect(f!.version).toBeUndefined();
    expect(f!.ref).toBeUndefined();
    expect(existsSync(f!.stagedPath)).toBe(true);
  });

  it('injected sourceLayer is NOT disposed by resolve or resolveForApply', async () => {
    // Regression: resolve/resolveForApply must NOT call dispose on a caller-injected
    // layer — the caller owns disposal. An injected fake whose dispose throws would
    // propagate and fail the test if the contract is broken.
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, { name: 'A', version: '1.0.0' });

    const source = new InMemorySource(
      new Map(),
      new Map([['https://x/A.git', ['1.0.0']]]),
    );
    let disposeCallCount = 0;
    (source as unknown as { dispose: () => Promise<void> }).dispose =
      async () => {
        disposeCallCount++;
      };

    await resolve(
      checkout,
      { kind: 'verify' },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(disposeCallCount, 'resolve must not dispose an injected layer').toBe(
      0,
    );

    await resolveForApply(
      checkout,
      { kind: 'verify' },
      { sourceLayer: source, tempDir: testDir },
    );
    expect(
      disposeCallCount,
      'resolveForApply must not dispose an injected layer',
    ).toBe(0);
  });

  it('resolveForApply returns an empty plan on an unsatisfiable request', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'A',
        location: 'https://x/A.git',
        version: '^1.0.0',
        private: false,
      },
      {
        name: 'C',
        location: 'https://x/C.git',
        version: '^1.0.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'A',
      version: '1.6.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '>=1.3.0' }],
    });
    await installModule(checkout, {
      name: 'C',
      version: '1.2.0',
      modules: [{ name: 'B', location: 'https://x/B.git', version: '~1.3.0' }],
    });
    await installModule(checkout, { name: 'B', version: '1.3.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/A.git@v1.8.0',
        {
          cardKeyPrefix: 'A',
          name: 'A',
          version: '1.8.0',
          modules: [
            { name: 'B', location: 'https://x/B.git', version: '>=2.0.0' },
          ],
        },
      ],
      [
        'https://x/B.git@v2.0.0',
        {
          cardKeyPrefix: 'B',
          name: 'B',
          version: '2.0.0',
          modules: [],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/A.git', ['1.8.0', '1.6.0']],
      ['https://x/C.git', ['1.2.0']],
      ['https://x/B.git', ['2.0.0', '1.3.0']],
    ]);
    const seals = new Map<string, Array<[string, string]>>([
      ['https://x/A.git@v1.8.0', [['1.6.0', '1.8.0']]],
      ['https://x/B.git@v2.0.0', [['1.3.0', '2.0.0']]],
    ]);
    const source = new InMemorySource(configs, available, new Map(), seals);

    const { plan, resolved } = await resolveForApply(
      checkout,
      { kind: 'update', module: 'A', to: '1.8.0' as Version },
      { sourceLayer: source, tempDir: join(testDir, 'apply-fetch-conflict') },
    );

    expect(plan.ok).toBe(false);
    expect(resolved).toEqual([]);
  });

  it('add: an undemanded bystander contributes no pin frame to the refusal', async () => {
    const checkout = buildProjectWithModules([
      {
        name: 'E',
        location: 'https://x/E.git',
        version: '^1.4.0',
        private: false,
      },
    ]);
    await installModule(checkout, {
      name: 'E',
      version: '1.4.0',
      modules: [{ name: 'C', location: 'https://x/C.git', version: '1.0.0' }],
    });
    await installModule(checkout, { name: 'C', version: '1.0.0' });

    const configs = new Map<string, FakeModuleConfig>([
      [
        'https://x/L.git@v2.0.0',
        {
          cardKeyPrefix: 'L',
          name: 'L',
          version: '2.0.0',
          modules: [
            { name: 'C', location: 'https://x/C.git', version: '~1.1.0' },
          ],
        },
      ],
    ]);
    const available = new Map([
      ['https://x/E.git', ['1.4.0', '1.0.0']],
      ['https://x/L.git', ['2.0.0', '1.0.0']],
      ['https://x/C.git', ['1.1.0', '1.0.0']],
    ]);
    const source = new InMemorySource(configs, available);

    const result = await resolve(
      checkout,
      {
        kind: 'add',
        name: 'L',
        source: { location: 'https://x/L.git', private: false },
        range: '2.0.0' as VersionRange,
      },
      { sourceLayer: source, tempDir: testDir },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // C (the genuinely over-constrained dep) and L (whose pin excludes the
    // workable 1.0.0) explain the refusal; bystander E, which nothing
    // demanded to move, must not surface a frame.
    expect(result.conflicts.map((c) => c.module).sort()).toEqual(['C', 'L']);
    const c = result.conflicts.find((x) => x.module === 'C')!;
    expect(c.demands).toHaveLength(2);
    const l = result.conflicts.find((x) => x.module === 'L')!;
    expect(l.pinned).toEqual({ range: '2.0.0' });
  });

  describe('transitives float to the newest their parents allow', () => {
    // Unconditional: a transitive floats whether or not it is installed and
    // whether or not a parent is moving. Gating it on a moved parent was
    // considered and dropped -- the cheap check is not accurate enough to be
    // worth a second rule -- so an unrelated add can carry a transitive up.
    it('add: a fresh transitive takes the newest in range, not the oldest', async () => {
      const checkout = buildProjectWithModules([]);

      // Every B satisfies S's floorless '1.x', so only the candidate ordering
      // decides which one lands.
      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/S.git@v1.3.0',
          {
            cardKeyPrefix: 'S',
            name: 'S',
            version: '1.3.0',
            modules: [
              { name: 'B', location: 'https://x/B.git', version: '1.x' },
            ],
          },
        ],
        [
          'https://x/B.git@v1.4.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.4.0', modules: [] },
        ],
        [
          'https://x/B.git@v1.0.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.0.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/S.git', ['1.3.0']],
        ['https://x/B.git', ['1.4.0', '1.0.0']],
      ]);
      const source = new InMemorySource(
        configs,
        available,
        new Map(),
        new Map(),
      );

      const result = await resolve(
        checkout,
        {
          kind: 'add',
          name: 'S',
          source: { location: 'https://x/S.git', private: false },
          range: undefined,
        },
        { sourceLayer: source, tempDir: testDir },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const byModule = new Map(result.changes.map((c) => [c.module, c]));
      expect(byModule.get('B')).toMatchObject({ from: null, to: '1.4.0' });
    });

    it('add: an installed transitive is carried up by an unrelated add', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'S',
          location: 'https://x/S.git',
          version: '^1.3.0',
          private: false,
        },
      ]);
      await installModule(checkout, {
        name: 'S',
        version: '1.3.0',
        modules: [{ name: 'B', location: 'https://x/B.git', version: '1.x' }],
      });
      await installModule(checkout, { name: 'B', version: '1.3.0' });

      // Nothing about adding E forces B to move.
      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/E.git@v1.0.0',
          { cardKeyPrefix: 'E', name: 'E', version: '1.0.0', modules: [] },
        ],
        [
          'https://x/S.git@v1.3.0',
          {
            cardKeyPrefix: 'S',
            name: 'S',
            version: '1.3.0',
            modules: [
              { name: 'B', location: 'https://x/B.git', version: '1.x' },
            ],
          },
        ],
        [
          'https://x/B.git@v1.4.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.4.0', modules: [] },
        ],
        [
          'https://x/B.git@v1.3.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.3.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/E.git', ['1.0.0']],
        ['https://x/S.git', ['1.3.0']],
        ['https://x/B.git', ['1.4.0', '1.3.0']],
      ]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        {
          kind: 'add',
          name: 'E',
          source: { location: 'https://x/E.git', private: false },
          range: undefined,
        },
        { sourceLayer: source, tempDir: testDir },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const byModule = new Map(result.changes.map((c) => [c.module, c]));
      expect(byModule.get('B')).toMatchObject({ from: '1.3.0', to: '1.4.0' });
    });

    it('add: a transitive missing from disk takes the newest in range', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'S',
          location: 'https://x/S.git',
          version: '^1.3.0',
          private: false,
        },
      ]);
      await installModule(checkout, {
        name: 'S',
        version: '1.3.0',
        modules: [{ name: 'B', location: 'https://x/B.git', version: '1.x' }],
      });

      // B is declared by S but was never vendored -- a partial install, a
      // hand-deleted module dir, or a dep added without re-installing -- so it
      // reports from: null rather than a move.
      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/E.git@v1.0.0',
          { cardKeyPrefix: 'E', name: 'E', version: '1.0.0', modules: [] },
        ],
        [
          'https://x/S.git@v1.3.0',
          {
            cardKeyPrefix: 'S',
            name: 'S',
            version: '1.3.0',
            modules: [
              { name: 'B', location: 'https://x/B.git', version: '1.x' },
            ],
          },
        ],
        [
          'https://x/B.git@v1.4.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.4.0', modules: [] },
        ],
        [
          'https://x/B.git@v1.3.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.3.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/E.git', ['1.0.0']],
        ['https://x/S.git', ['1.3.0']],
        ['https://x/B.git', ['1.4.0', '1.3.0']],
      ]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        {
          kind: 'add',
          name: 'E',
          source: { location: 'https://x/E.git', private: false },
          range: undefined,
        },
        { sourceLayer: source, tempDir: testDir },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const byModule = new Map(result.changes.map((c) => [c.module, c]));
      expect(byModule.get('B')).toMatchObject({ from: null, to: '1.4.0' });
    });

    it('update: a moving parent and its transitive both move', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'S',
          location: 'https://x/S.git',
          version: '^1.0.0',
          private: false,
        },
      ]);
      await installModule(checkout, {
        name: 'S',
        version: '1.0.0',
        modules: [{ name: 'B', location: 'https://x/B.git', version: '1.x' }],
      });
      await installModule(checkout, { name: 'B', version: '1.3.0' });

      // S 1.1.0 still declares only '1.x' for B, so B 1.3.0 satisfies every
      // edge: nothing forces B up, and both moves land in one plan.
      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/S.git@v1.1.0',
          {
            cardKeyPrefix: 'S',
            name: 'S',
            version: '1.1.0',
            modules: [
              { name: 'B', location: 'https://x/B.git', version: '1.x' },
            ],
          },
        ],
        [
          'https://x/B.git@v1.4.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.4.0', modules: [] },
        ],
        [
          'https://x/B.git@v1.3.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.3.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/S.git', ['1.1.0', '1.0.0']],
        ['https://x/B.git', ['1.4.0', '1.3.0']],
      ]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/S.git@v1.1.0', [['1.0.0', '1.1.0']]],
        ['https://x/B.git@v1.4.0', [['1.3.0', '1.4.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        { kind: 'update', module: 'S' },
        { sourceLayer: source, tempDir: testDir },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const byModule = new Map(result.changes.map((c) => [c.module, c]));
      expect(byModule.get('S')).toMatchObject({ from: '1.0.0', to: '1.1.0' });
      expect(byModule.get('B')).toMatchObject({ from: '1.3.0', to: '1.4.0' });
    });

    it('add: a bystanding root keeps its installed version', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'R',
          location: 'https://x/R.git',
          version: '1.x',
          private: false,
        },
      ]);
      await installModule(checkout, { name: 'R', version: '1.3.0' });

      // Same shape as the transitive above, but R is a root: it stays put.
      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/E.git@v1.0.0',
          { cardKeyPrefix: 'E', name: 'E', version: '1.0.0', modules: [] },
        ],
        [
          'https://x/R.git@v1.4.0',
          { cardKeyPrefix: 'R', name: 'R', version: '1.4.0', modules: [] },
        ],
        [
          'https://x/R.git@v1.3.0',
          { cardKeyPrefix: 'R', name: 'R', version: '1.3.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/E.git', ['1.0.0']],
        ['https://x/R.git', ['1.4.0', '1.3.0']],
      ]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/R.git@v1.4.0', [['1.3.0', '1.4.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        {
          kind: 'add',
          name: 'E',
          source: { location: 'https://x/E.git', private: false },
          range: undefined,
        },
        { sourceLayer: source, tempDir: testDir },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.changes.find((c) => c.module === 'R')).toBeUndefined();
    });
  });

  describe('refusals for a module drifted above its range', () => {
    it('update: a downgrade refusal cites the nearest version, not the oldest', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'A',
          location: 'https://x/A.git',
          version: '^1.0.0',
          private: false,
        },
      ]);
      await installModule(checkout, { name: 'A', version: '2.0.0' });

      const source = new InMemorySource(
        new Map(),
        new Map([['https://x/A.git', ['1.3.0', '1.2.0', '1.0.0']]]),
      );
      const result = await resolve(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.conflicts).toHaveLength(1);
      expect(result.conflicts[0].downgrade).toEqual({
        from: '2.0.0',
        to: '1.3.0',
      });
    });

    it('update: a downgrade does not mask a coexisting pin block', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'C',
          location: 'https://x/C.git',
          version: '^1.0.0',
          private: false,
        },
      ]);
      await installModule(checkout, { name: 'C', version: '2.0.0' });

      const source = new InMemorySource(
        new Map(),
        new Map([['https://x/C.git', ['2.5.0', '1.3.0']]]),
      );
      const result = await resolve(
        checkout,
        { kind: 'update', module: 'C' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.conflicts).toHaveLength(1);
      expect(result.conflicts[0].downgrade).toEqual({
        from: '2.0.0',
        to: '1.3.0',
      });
      expect(result.conflicts[0].pinned).toEqual({
        range: '^1.0.0',
      });
      const reason = conflictReason(result.conflicts[0]);
      expect(reason).toContain('cannot downgrade from 2.0.0 to 1.3.0');
      expect(reason).toContain(
        "declared as '^1.0.0' in this project; a version outside it may be needed",
      );
    });
  });

  describe('missing version defaults to 1.x', () => {
    it('update: a root declared without a version stays within 1.x', async () => {
      const checkout = buildProjectWithModules([
        { name: 'A', location: 'https://x/A.git', private: false },
      ]);
      await installModule(checkout, { name: 'A', version: '1.2.0' });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/A.git@v1.6.0',
          { cardKeyPrefix: 'A', name: 'A', version: '1.6.0', modules: [] },
        ],
        [
          'https://x/A.git@v2.0.0',
          { cardKeyPrefix: 'A', name: 'A', version: '2.0.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/A.git', ['2.0.0', '1.6.0', '1.2.0']],
      ]);
      // Both moves are sealed, so the assumed range is the only discriminator.
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/A.git@v1.6.0', [['1.2.0', '1.6.0']]],
        ['https://x/A.git@v2.0.0', [['1.2.0', '2.0.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.changes).toHaveLength(1);
      expect(result.changes[0]).toMatchObject({
        module: 'A',
        from: '1.2.0',
        to: '1.6.0',
      });
    });

    it('updateAll: a dependency edge without a version demands 1.x', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'A',
          location: 'https://x/A.git',
          version: '^1.0.0',
          private: false,
        },
      ]);
      await installModule(checkout, {
        name: 'A',
        version: '1.0.0',
        modules: [{ name: 'B', location: 'https://x/B.git' }],
      });
      await installModule(checkout, { name: 'B', version: '1.0.0' });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/B.git@v1.5.0',
          { cardKeyPrefix: 'B', name: 'B', version: '1.5.0', modules: [] },
        ],
        [
          'https://x/B.git@v2.0.0',
          { cardKeyPrefix: 'B', name: 'B', version: '2.0.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/A.git', ['1.0.0']],
        ['https://x/B.git', ['2.0.0', '1.5.0', '1.0.0']],
      ]);
      // Both moves are sealed, so the assumed range is the only discriminator.
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/B.git@v1.5.0', [['1.0.0', '1.5.0']]],
        ['https://x/B.git@v2.0.0', [['1.0.0', '2.0.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        { kind: 'updateAll' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const b = result.changes.find((c) => c.module === 'B');
      expect(b).toMatchObject({ from: '1.0.0', to: '1.5.0' });
    });

    it('update: a pin conflict names the assumed 1.x range', async () => {
      const checkout = buildProjectWithModules([
        { name: 'E', location: 'https://x/E.git', private: false },
      ]);
      await installModule(checkout, { name: 'E', version: '1.0.0' });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/E.git@v2.0.0',
          { cardKeyPrefix: 'E', name: 'E', version: '2.0.0', modules: [] },
        ],
      ]);
      const available = new Map([['https://x/E.git', ['2.0.0']]]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/E.git@v2.0.0', [['1.0.0', '2.0.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        { kind: 'update', module: 'E' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.conflicts).toHaveLength(1);
      expect(result.conflicts[0].pinned).toEqual({
        range: '1.x',
        assumed: true,
      });
      expect(conflictReason(result.conflicts[0])).toContain("assumed '1.x'");
    });

    it('verify: an installed root outside the assumed 1.x is not flagged', async () => {
      const checkout = buildProjectWithModules([
        { name: 'G', location: 'https://x/G.git', private: false },
      ]);
      await installModule(checkout, { name: 'G', version: '2.0.0' });

      const source = new InMemorySource(
        new Map(),
        new Map([['https://x/G.git', ['2.0.0']]]),
      );
      const result = await resolve(
        checkout,
        { kind: 'verify' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result).toEqual({ ok: true, changes: [] });
    });

    it('update: a bystander outside the assumed 1.x keeps its installed version', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'A',
          location: 'https://x/A.git',
          version: '^1.0.0',
          private: false,
        },
        { name: 'H', location: 'https://x/H.git', private: false },
      ]);
      await installModule(checkout, { name: 'A', version: '1.0.0' });
      await installModule(checkout, { name: 'H', version: '2.0.0' });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/A.git@v1.1.0',
          { cardKeyPrefix: 'A', name: 'A', version: '1.1.0', modules: [] },
        ],
      ]);
      const available = new Map([
        ['https://x/A.git', ['1.1.0', '1.0.0']],
        ['https://x/H.git', ['2.0.0', '1.0.0']],
      ]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/A.git@v1.1.0', [['1.0.0', '1.1.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const result = await resolve(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.changes.map((c) => c.module)).toEqual(['A']);
    });
  });

  describe('the assumed 1.x is written back as a declaration', () => {
    /**
     * Root A pinned `^1.0.0` and installed 1.0.0, with 1.1.0 available and
     * sealed — so `update A` always has one move to make. The second root is
     * supplied by the caller and never moves, which is the point: it is the
     * bystander whose declaration the sweep has to reach.
     */
    async function buildSweepFixture(bystander: {
      setting: ModuleSetting;
      installed: string;
      available?: string[];
    }) {
      const checkout = buildProjectWithModules([
        {
          name: 'A',
          location: 'https://x/A.git',
          version: '^1.0.0',
          private: false,
        },
        bystander.setting,
      ]);
      await installModule(checkout, { name: 'A', version: '1.0.0' });
      await installModule(checkout, {
        name: bystander.setting.name,
        version: bystander.installed,
      });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/A.git@v1.1.0',
          { cardKeyPrefix: 'A', name: 'A', version: '1.1.0', modules: [] },
        ],
      ]);
      const available = new Map([['https://x/A.git', ['1.1.0', '1.0.0']]]);
      if (bystander.available) {
        available.set(bystander.setting.location, bystander.available);
      }
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/A.git@v1.1.0', [['1.0.0', '1.1.0']]],
      ]);
      return {
        checkout,
        source: new InMemorySource(configs, available, new Map(), seals),
      };
    }

    it('update: a version-less root that moves carries 1.x into its declaration', async () => {
      const checkout = buildProjectWithModules([
        { name: 'A', location: 'https://x/A.git', private: false },
      ]);
      await installModule(checkout, { name: 'A', version: '1.2.0' });

      const configs = new Map<string, FakeModuleConfig>([
        [
          'https://x/A.git@v1.6.0',
          { cardKeyPrefix: 'A', name: 'A', version: '1.6.0', modules: [] },
        ],
      ]);
      const available = new Map([['https://x/A.git', ['1.6.0', '1.2.0']]]);
      const seals = new Map<string, Array<[string, string]>>([
        ['https://x/A.git@v1.6.0', [['1.2.0', '1.6.0']]],
      ]);
      const source = new InMemorySource(configs, available, new Map(), seals);

      const { plan, resolved } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(plan.ok).toBe(true);
      expect(resolved).toHaveLength(1);
      // The applier persists `declaration.versionRange` verbatim, so the
      // assumption reaches cardsConfig.json through the moved entry itself.
      expect(resolved[0].declaration.versionRange).toBe('1.x');
    });

    it('update: a version-less root that stays put is returned as a backfill', async () => {
      const { checkout, source } = await buildSweepFixture({
        setting: { name: 'H', location: 'https://x/H.git', private: false },
        installed: '1.0.0',
        available: ['1.0.0'],
      });

      const { plan, resolved, backfill } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(plan.ok).toBe(true);
      // H never moves, so it is not re-fetched or re-installed...
      expect(resolved.map((r) => r.declaration.name)).toEqual(['A']);
      // ...but its assumed range is still written down.
      expect(backfill).toEqual([
        {
          name: 'H',
          location: 'https://x/H.git',
          private: false,
          version: '1.x',
        },
      ]);
    });

    it('a tagless root is left without a declared version', async () => {
      const { checkout, source } = await buildSweepFixture({
        setting: { name: 'H', location: 'file:/somewhere/H', private: false },
        installed: '1.0.0',
      });

      const { backfill } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      // A source with no tags is never asked for versions, so nothing binds
      // it — and a written range would, the moment it grows tags. `import`
      // declines to write one for the same reason.
      expect(backfill).toEqual([]);
    });

    it('a root drifted above the assumed range is left alone', async () => {
      const { checkout, source } = await buildSweepFixture({
        setting: { name: 'H', location: 'https://x/H.git', private: false },
        installed: '2.0.0',
        available: ['2.0.0'],
      });

      const { backfill } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      // 2.0.0 is exempt from the assumed pin as pre-existing drift, so 1.x is
      // not what governs H — writing it down would be a false declaration.
      expect(backfill).toEqual([]);
    });

    it('an explicitly declared range is never rewritten', async () => {
      const { checkout, source } = await buildSweepFixture({
        setting: {
          name: 'H',
          location: 'https://x/H.git',
          version: '^1.0.0',
          private: false,
        },
        installed: '1.0.0',
        available: ['1.0.0'],
      });

      const { backfill } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A' },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(backfill).toEqual([]);
    });

    it('a refused resolution writes nothing back', async () => {
      const { checkout, source } = await buildOutOfPinFixture();
      // Give the drifted-in bystander a version-less declaration, so a
      // successful resolve would have backfilled it.
      checkout.configuration.modules.push({
        name: 'D',
        location: 'https://x/D.git',
        private: false,
      });
      await installModule(checkout, { name: 'D', version: '1.0.0' });

      const { plan, resolved, backfill } = await resolveForApply(
        checkout,
        { kind: 'update', module: 'A', to: '1.8.0' as Version },
        { sourceLayer: source, tempDir: testDir },
      );

      expect(plan.ok).toBe(false);
      expect(resolved).toEqual([]);
      expect(backfill).toEqual([]);
    });
  });

  describe('module names that would escape their folder', () => {
    /**
     * Clears the staging folder before writing, as the git and file
     * sources do, so a name that escapes the staging folder would take
     * whatever it points at with it.
     */
    class ClearingSource extends InMemorySource {
      async fetch(target: FetchTarget, destRoot: string, nameHint: string) {
        await rm(join(destRoot, nameHint), { recursive: true, force: true });
        return super.fetch(target, destRoot, nameHint);
      }
    }

    const tempDir = () => join(minimalPath, '.temp', 'resolve');

    /** A folder with a file in it where `../evil` points from the temp dir. */
    async function sentinel(): Promise<string> {
      const dir = pathResolve(tempDir(), '../evil');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'keep.txt'), 'keep');
      return join(dir, 'keep.txt');
    }

    it('refuses a dependency name read from an installed module', async () => {
      const checkout = buildProjectWithModules([
        {
          name: 'A',
          location: 'https://x/A.git',
          version: '^1.0.0',
          private: false,
        },
      ]);
      await installModule(checkout, {
        name: 'A',
        version: '1.0.0',
        modules: [{ name: '../evil', location: 'https://x/evil.git' }],
      });
      const keep = await sentinel();
      const source = new ClearingSource(
        new Map(),
        new Map([
          ['https://x/A.git', ['1.0.0']],
          ['https://x/evil.git', ['1.0.0']],
        ]),
      );

      await expect(
        resolveForApply(
          checkout,
          { kind: 'updateAll' },
          { sourceLayer: source, tempDir: tempDir() },
        ),
      ).rejects.toThrow(/Invalid name "\.\.\/evil"/);
      expect(source.fetchLog).toEqual([]);
      expect(existsSync(keep)).toBe(true);
    });

    it('refuses a dependency name read from a git source', async () => {
      // The metadata comes from a real git repository through the git
      // source layer; only the location and staging are faked.
      const repo = join(testDir, 'evil-repo');
      rmSync(repo, { recursive: true, force: true });
      mkdirSync(join(repo, '.cards', 'local'), { recursive: true });
      await writeFile(
        join(repo, '.cards', 'local', 'cardsConfig.json'),
        JSON.stringify({
          cardKeyPrefix: 'A',
          name: 'A',
          modules: [{ name: '../evil', location: 'https://x/evil.git' }],
        }),
      );
      const git = simpleGit(repo, {
        config: ['user.name=Test', 'user.email=test@test.com'],
      });
      await git.init().add('.').commit('init');
      await git.addTag('v1.0.0');

      const gitLayer = new GitSourceLayer();
      class GitBackedSource extends ClearingSource {
        async readMetadata(_: Source, version: Version | null) {
          return gitLayer.readMetadata({ location: repo }, version, repo);
        }
      }
      const checkout = buildProjectWithModules([]);
      const keep = await sentinel();
      const source = new GitBackedSource(
        new Map(),
        new Map([
          ['https://x/A.git', ['1.0.0']],
          ['https://x/evil.git', ['1.0.0']],
        ]),
      );

      try {
        await expect(
          resolveForApply(
            checkout,
            {
              kind: 'add',
              name: 'A',
              source: { location: 'https://x/A.git', private: false },
              range: undefined,
            },
            { sourceLayer: source, tempDir: tempDir() },
          ),
        ).rejects.toThrow('Cannot read the module configuration');
      } finally {
        await gitLayer.dispose();
      }
      expect(source.fetchLog).toEqual([]);
      expect(existsSync(keep)).toBe(true);
    });
  });
});
