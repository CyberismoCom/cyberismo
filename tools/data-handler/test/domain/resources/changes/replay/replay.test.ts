// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ModuleReplayConflictError,
  ModuleReplayFailedError,
  ModuleValidationFailedError,
  executeModuleReplays,
  filterStepsToApplied,
  planModuleReplays,
} from '../../../../../src/domain/resources/changes/replay/replay.js';
import { formatSealFileName } from '../../../../../src/infra/replay-log/seal-files.js';
import { ResourceMutations } from '../../../../../src/domain/resources/changes/resource-mutations.js';
import { DHValidationError } from '../../../../../src/shared/exceptions/index.js';
import {
  installedModule,
  logLine,
  resolvedModule,
} from '../../../../helpers/replay-fixtures.js';

import type { SealSpec } from '../../../../helpers/replay-fixtures.js';
import type { ConfigurationLogEntry } from '../../../../../src/infra/replay-log/configuration-logger.js';
import type {
  ModuleInstallation,
  ResolvedModule,
} from '../../../../../src/domain/resources/changes/replay/module-types.js';
import type { Checkout } from '../../../../../src/state/checkout/checkout.js';
import type { ReplayStep } from '../../../../../src/domain/resources/changes/replay/replay.js';

const tmpDir = join(import.meta.dirname, 'tmp-replay-test');

function makeInstalled(
  name: string,
  location: string,
  version: string | undefined,
  seals: SealSpec[] = [],
): ModuleInstallation {
  return installedModule({
    name,
    location,
    version,
    project: tmpDir,
    path: join(tmpDir, 'installed', name),
    seals,
  });
}

function makeResolved(
  name: string,
  location: string,
  version: string | undefined,
  seals: SealSpec[] = [],
): ResolvedModule {
  return resolvedModule({
    name,
    location,
    version,
    project: tmpDir,
    stagedPath: join(tmpDir, 'staged', name),
    seals,
  });
}

describe('planModuleReplays', () => {
  beforeEach(async () => {
    await mkdir(tmpDir, { recursive: true });
  });
  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('bootstrap: no installed entry for the source yields no step', async () => {
    const resolved = makeResolved('mod', 'file:/x', '1.0.0', [
      {
        from: '0.0.0',
        to: '1.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    expect(await planModuleReplays([resolved], [])).toEqual([]);
  });

  it('installed version missing yields no step', async () => {
    const installed = makeInstalled('mod', 'file:/x', undefined);
    const resolved = makeResolved('mod', 'file:/x', '1.0.0', [
      {
        from: '0.0.0',
        to: '1.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    expect(await planModuleReplays([resolved], [installed])).toEqual([]);
  });

  it('resolved version missing yields no step', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', undefined, [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    expect(await planModuleReplays([resolved], [installed])).toEqual([]);
  });

  it('from == to yields no step', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', '1.0.0', [
      {
        from: '0.0.0',
        to: '1.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    expect(await planModuleReplays([resolved], [installed])).toEqual([]);
  });

  it('empty chain in range yields no step', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0', [
      {
        from: '0.0.0',
        to: '1.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    // A patch jump within one minor line: no seal covers (1.0.0, 1.0.1], and
    // because from and to share a minor line that empty range is a no-op
    // rather than a gap.
    const resolved = makeResolved('mod', 'file:/x', '1.0.1', [
      {
        from: '0.0.0',
        to: '1.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    expect(await planModuleReplays([resolved], [installed])).toEqual([]);
  });

  it('downgrade is a conflict', async () => {
    const installed = makeInstalled('mod', 'file:/x', '2.0.0');
    const resolved = makeResolved('mod', 'file:/x', '1.0.0');
    const error = await planModuleReplays([resolved], [installed]).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ModuleReplayConflictError);
    expect(error.conflicts).toEqual([
      {
        modulePrefix: 'mod',
        kind: 'downgrade',
        detail: expect.stringContaining('2.0.0'),
      },
    ]);
    expect(error.message).toContain('No files were changed.');
  });

  it('diverged seals are a non_linear conflict naming the missing file', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.1.0', [
      {
        from: '1.0.0',
        to: '1.1.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    const resolved = makeResolved('mod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/b')],
      },
    ]);
    const error = await planModuleReplays([resolved], [installed]).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ModuleReplayConflictError);
    expect(error.conflicts).toHaveLength(1);
    expect(error.conflicts[0].kind).toBe('non_linear');
    expect(error.conflicts[0].detail).toContain(
      formatSealFileName('1.0.0', '1.1.0'),
    );
  });

  it('a gap in the staged chain is a chain_gap conflict', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    // The staged chain starts at 2.0.0 but the update begins at 1.0.0.
    const resolved = makeResolved('mod', 'file:/x', '3.0.0', [
      {
        from: '2.0.0',
        to: '3.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);
    const error = await planModuleReplays([resolved], [installed]).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ModuleReplayConflictError);
    expect(error.conflicts).toHaveLength(1);
    expect(error.conflicts[0].kind).toBe('chain_gap');
    expect(error.conflicts[0].detail).toMatch(/gap/i);
  });

  it('conflicts from multiple modules are reported together', async () => {
    const installedA = makeInstalled('aaa', 'file:/a', '2.0.0');
    const resolvedA = makeResolved('aaa', 'file:/a', '1.0.0');
    const installedB = makeInstalled('bbb', 'file:/b', '1.0.0');
    const resolvedB = makeResolved('bbb', 'file:/b', '3.0.0', [
      {
        from: '2.0.0',
        to: '3.0.0',
        lines: [logLine('resource_delete', 'bbb/fieldTypes/a')],
      },
    ]);
    const error = await planModuleReplays(
      [resolvedA, resolvedB],
      [installedA, installedB],
    ).catch((e) => e);
    expect(error).toBeInstanceOf(ModuleReplayConflictError);
    expect(error.conflicts).toHaveLength(2);
    const kinds = new Map(
      error.conflicts.map((c: { modulePrefix: string; kind: string }) => [
        c.modulePrefix,
        c.kind,
      ]),
    );
    expect(kinds.get('aaa')).toBe('downgrade');
    expect(kinds.get('bbb')).toBe('chain_gap');
  });

  it('happy path: one seal with two entries becomes one step in order', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [
          logLine('resource_delete', 'mod/fieldTypes/first', {
            type: 'fieldTypes',
          }),
          logLine('resource_delete', 'mod/fieldTypes/second', {
            type: 'fieldTypes',
          }),
        ],
      },
    ]);

    const steps = await planModuleReplays([resolved], [installed]);
    expect(steps).toHaveLength(1);
    expect(steps[0].modulePrefix).toBe('mod');
    expect(steps[0].fromVersion).toBe('1.0.0');
    expect(steps[0].toVersion).toBe('2.0.0');
    expect(steps[0].seals).toHaveLength(1);
    expect(steps[0].seals[0].seal.fileName).toBe(
      formatSealFileName('1.0.0', '2.0.0'),
    );
    expect(steps[0].seals[0].entries.map((e) => e.target)).toEqual([
      'mod/fieldTypes/first',
      'mod/fieldTypes/second',
    ]);
  });

  it('cross-module workflow-state change + card-type workflow change is a split_workflow_ownership conflict', async () => {
    const installedWf = makeInstalled('wf', 'file:/wf', '1.0.0');
    const resolvedWf = makeResolved('wf', 'file:/wf', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [
          logLine('resource_update', 'wf/workflows/Flow', {
            key: 'states',
            operation: { name: 'change' },
          }),
        ],
      },
    ]);
    const installedCt = makeInstalled('ct', 'file:/ct', '1.0.0');
    const resolvedCt = makeResolved('ct', 'file:/ct', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [
          logLine('resource_update', 'ct/cardTypes/Task', {
            key: 'workflow',
            operation: { name: 'change' },
          }),
        ],
      },
    ]);
    const error = await planModuleReplays(
      [resolvedWf, resolvedCt],
      [installedWf, installedCt],
    ).catch((e) => e);
    expect(error).toBeInstanceOf(ModuleReplayConflictError);
    const split = error.conflicts.find(
      (c: { kind: string }) => c.kind === 'split_workflow_ownership',
    );
    expect(split).toBeDefined();
    expect(split.modulePrefix).toBe('ct');
  });

  it('same-module workflow-state + card-type workflow change is not a split conflict', async () => {
    const installed = makeInstalled('mod', 'file:/m', '1.0.0');
    const resolved = makeResolved('mod', 'file:/m', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [
          logLine('resource_update', 'mod/workflows/Flow', {
            key: 'states',
            operation: { name: 'remove' },
          }),
          logLine('resource_update', 'mod/cardTypes/Task', {
            key: 'workflow',
            operation: { name: 'change' },
          }),
        ],
      },
    ]);
    // Both changes are owned by the same module and replay in version order;
    // no cross-module ordering hazard, so planning succeeds.
    const steps = await planModuleReplays([resolved], [installed]);
    expect(steps).toHaveLength(1);
  });

  it('correlates by name: a module that moved source is still an update', async () => {
    const installed = makeInstalled('mod', 'file:/old-host', '1.0.0');
    const resolved = makeResolved('mod', 'file:/new-host', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);

    const steps = await planModuleReplays([resolved], [installed]);
    expect(steps).toHaveLength(1);
    expect(steps[0].modulePrefix).toBe('mod');
  });

  it('correlates by name: an installation with no recoverable source is still an update', async () => {
    const installed = makeInstalled('mod', '', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a')],
      },
    ]);

    const steps = await planModuleReplays([resolved], [installed]);
    expect(steps).toHaveLength(1);
    expect(steps[0].fromVersion).toBe('1.0.0');
  });

  it('correlates by name: a different name is a bootstrap, not an update', async () => {
    // A prefix is a module's identity, so 'newmod' is a different module
    // than the installed 'mod' even from the same source: nothing to replay.
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('newmod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'newmod/fieldTypes/a')],
      },
    ]);

    expect(await planModuleReplays([resolved], [installed])).toEqual([]);
  });

  it('a malformed seal line throws at plan time naming module, seal and line', async () => {
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'mod/fieldTypes/a'), 'not json'],
      },
    ]);

    const error = await planModuleReplays([resolved], [installed]).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ModuleReplayConflictError);
    expect(error.message).toContain("module 'mod'");
    expect(error.message).toContain(formatSealFileName('1.0.0', '2.0.0'));
    expect(error.message).toContain('line 2');
  });

  it('retired, unknown and foreign entries are skipped and reported apart, not fatal', async () => {
    // A seal is an immutable record of what a published version did. An
    // operation this build lacks is the tool's gap, so the entries around
    // it still replay and the skip is reported rather than silent.
    const installed = makeInstalled('mod', 'file:/x', '1.0.0');
    const resolved = makeResolved('mod', 'file:/x', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [
          logLine('resource_delete', 'mod/fieldTypes/a'),
          JSON.stringify({
            timestamp: '2026-01-01T00:00:00.000Z',
            operation: 'resource_frobnicate',
            target: 'mod/fieldTypes/b',
          }),
          JSON.stringify({
            timestamp: '2026-01-01T00:00:00.000Z',
            operation: 'project_rename',
            target: 'newmod',
            parameters: { oldPrefix: 'mod', newPrefix: 'newmod' },
          }),
          logLine('resource_delete', 'host/cardTypes/a'),
        ],
      },
    ]);

    const steps = await planModuleReplays([resolved], [installed]);
    expect(steps).toHaveLength(1);
    expect(steps[0].seals).toHaveLength(1);
    expect(steps[0].seals[0].entries.map((e) => e.operation)).toEqual([
      'resource_delete',
    ]);
    expect(steps[0].seals[0].skipped).toEqual({
      retired: ['project_rename'],
      unknown: ['resource_frobnicate'],
      foreign: ['host/cardTypes/a'],
    });
  });

  it('steps come out in reverse resolved order (dependencies first)', async () => {
    const installedRoot = makeInstalled('root', 'file:/root', '1.0.0');
    const installedDep = makeInstalled('dep', 'file:/dep', '1.0.0');
    const resolvedRoot = makeResolved('root', 'file:/root', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'root/fieldTypes/a')],
      },
    ]);
    const resolvedDep = makeResolved('dep', 'file:/dep', '2.0.0', [
      {
        from: '1.0.0',
        to: '2.0.0',
        lines: [logLine('resource_delete', 'dep/fieldTypes/a')],
      },
    ]);

    // Resolver yields roots before transitive dependencies.
    const steps = await planModuleReplays(
      [resolvedRoot, resolvedDep],
      [installedRoot, installedDep],
    );
    expect(steps.map((s) => s.modulePrefix)).toEqual(['dep', 'root']);
  });
});

describe('filterStepsToApplied', () => {
  function bareStep(modulePrefix: string): ReplayStep {
    return {
      modulePrefix,
      fromVersion: '1.0.0',
      toVersion: '2.0.0',
      seals: [],
    };
  }

  it('keeps steps whose module applied and drops the rest, preserving order', () => {
    const steps = [bareStep('dep'), bareStep('mid'), bareStep('root')];
    const { executable, dropped } = filterStepsToApplied(steps, [
      'root',
      'dep',
    ]);
    expect(executable.map((s) => s.modulePrefix)).toEqual(['dep', 'root']);
    expect(dropped.map((s) => s.modulePrefix)).toEqual(['mid']);
  });

  it('passes everything through when all modules applied', () => {
    const steps = [bareStep('a'), bareStep('b')];
    const { executable, dropped } = filterStepsToApplied(steps, ['a', 'b']);
    expect(executable).toEqual(steps);
    expect(dropped).toEqual([]);
  });

  it('drops everything when nothing applied', () => {
    const steps = [bareStep('a')];
    const { executable, dropped } = filterStepsToApplied(steps, []);
    expect(executable).toEqual([]);
    expect(dropped).toEqual(steps);
  });
});

describe('executeModuleReplays', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fakeProject() {
    return {
      resources: { changed: vi.fn(), changedModules: vi.fn() },
      clearCards: vi.fn(),
      populateCaches: vi.fn().mockResolvedValue(undefined),
    } as unknown as Checkout;
  }

  function deleteEntry(target: string): ConfigurationLogEntry {
    return {
      timestamp: '2026-01-01T00:00:00.000Z',
      operation: 'resource_delete',
      target,
      parameters: { type: 'fieldTypes' },
    };
  }

  function step(
    modulePrefix: string,
    targets: string[],
    sealFrom = '1.0.0',
    sealTo = '2.0.0',
  ): ReplayStep {
    return {
      modulePrefix,
      fromVersion: sealFrom,
      toVersion: sealTo,
      seals: [
        {
          seal: {
            from: sealFrom,
            to: sealTo,
            fileName: formatSealFileName(sealFrom, sealTo),
          },
          entries: targets.map(deleteEntry),
          skipped: { retired: [], unknown: [], foreign: [] },
        },
      ],
    };
  }

  it('applies entries in step order with the replay origin', async () => {
    const applySpy = vi
      .spyOn(ResourceMutations.prototype, 'apply')
      .mockResolvedValue(undefined);
    const checkout = fakeProject();

    await executeModuleReplays(checkout, [
      step('dep', ['dep/fieldTypes/a', 'dep/fieldTypes/b']),
      step('root', ['root/fieldTypes/c']),
    ]);

    expect(applySpy).toHaveBeenCalledTimes(3);
    expect(applySpy.mock.calls.map(([input]) => input)).toMatchObject([
      { kind: 'delete', target: { prefix: 'dep', identifier: 'a' } },
      { kind: 'delete', target: { prefix: 'dep', identifier: 'b' } },
      { kind: 'delete', target: { prefix: 'root', identifier: 'c' } },
    ]);
    expect(applySpy.mock.calls.map(([, origin]) => origin)).toEqual([
      { kind: 'replay', modulePrefix: 'dep', cardTypeRenames: new Map() },
      { kind: 'replay', modulePrefix: 'dep', cardTypeRenames: new Map() },
      { kind: 'replay', modulePrefix: 'root', cardTypeRenames: new Map() },
    ]);
  });

  it('refreshes project caches once, after all chains', async () => {
    const applySpy = vi
      .spyOn(ResourceMutations.prototype, 'apply')
      .mockResolvedValue(undefined);
    const checkout = fakeProject();

    await executeModuleReplays(checkout, [
      step('dep', ['dep/fieldTypes/a']),
      step('root', ['root/fieldTypes/b']),
    ]);

    const changed = checkout.resources.changed as ReturnType<typeof vi.fn>;
    const clear = checkout.clearCards as ReturnType<typeof vi.fn>;
    const populate = checkout.populateCaches as ReturnType<typeof vi.fn>;
    expect(changed).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(populate).toHaveBeenCalledTimes(1);
    const lastApplyOrder = Math.max(...applySpy.mock.invocationCallOrder);
    expect(populate.mock.invocationCallOrder[0]).toBeGreaterThan(
      lastApplyOrder,
    );
  });

  it('does nothing for an empty plan', async () => {
    const applySpy = vi.spyOn(ResourceMutations.prototype, 'apply');
    const checkout = fakeProject();

    await executeModuleReplays(checkout, []);

    expect(applySpy).not.toHaveBeenCalled();
    expect(checkout.populateCaches).not.toHaveBeenCalled();
  });

  it('wraps the first failing apply in ModuleReplayFailedError with a 1-based sequence', async () => {
    const boom = new Error('cascade exploded');
    vi.spyOn(ResourceMutations.prototype, 'apply')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(boom);
    const checkout = fakeProject();

    const error = await executeModuleReplays(checkout, [
      step('mod', ['mod/fieldTypes/a', 'mod/fieldTypes/b']),
    ]).catch((e) => e);

    expect(error).toBeInstanceOf(ModuleReplayFailedError);
    expect(error.modulePrefix).toBe('mod');
    expect(error.sealFileName).toBe(formatSealFileName('1.0.0', '2.0.0'));
    expect(error.sequence).toBe(2);
    expect(error.cause).toBe(boom);
    expect(error.input).toMatchObject({ kind: 'delete' });
    expect(error.input.target.identifier).toBe('b');
    expect(error.message).toBe(
      "Updating module 'mod' failed. The project may be partly updated.",
    );
    expect(error.details).toEqual({
      module: 'mod',
      seal: formatSealFileName('1.0.0', '2.0.0'),
      entry: 2,
      mutation: error.input,
    });
    expect(error.detail).toContain('entry 2, mutation: {"kind":"delete"');
    expect(error.detail).toContain('cascade exploded');
    expect(checkout.populateCaches).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a DomainError, with its message',
      new DHValidationError('Field type a is in use.'),
      "Updating module 'mod' failed: Field type a is in use. The project may be partly updated.",
    ],
    [
      'any other error, without its message',
      new Error('ENOENT: /srv/projects/x/.cards/local/fieldTypes/a.json'),
      "Updating module 'mod' failed. The project may be partly updated.",
    ],
  ])('names the cause when it is %s', async (_, cause, message) => {
    vi.spyOn(ResourceMutations.prototype, 'apply').mockRejectedValueOnce(cause);

    const error = await executeModuleReplays(fakeProject(), [
      step('mod', ['mod/fieldTypes/a']),
    ]).catch((e) => e);

    expect(error).toBeInstanceOf(ModuleReplayFailedError);
    expect(error.message).toBe(message);
    expect(error.detail).toContain(cause.message);
  });

  it('says no changes were kept once the rollback restored the files', async () => {
    vi.spyOn(ResourceMutations.prototype, 'apply').mockRejectedValueOnce(
      new Error('cascade exploded'),
    );

    const error = await executeModuleReplays(fakeProject(), [
      step('mod', ['mod/fieldTypes/a']),
    ]).catch((e) => e);
    error.markRolledBack();

    expect(error).toBeInstanceOf(ModuleReplayFailedError);
    expect(error.code).toBe('replay-failed');
    expect(error.rolledBack).toBe(true);
    expect(error.message).toBe(
      "Updating module 'mod' failed. No changes were kept.",
    );
    expect(error.stack).toContain('No changes were kept.');
    expect(error.stack).not.toContain('partly updated');
  });

  it('wraps an entry conversion failure in ModuleReplayFailedError', async () => {
    const applySpy = vi.spyOn(ResourceMutations.prototype, 'apply');
    const checkout = fakeProject();
    const malformed: ConfigurationLogEntry = {
      timestamp: '2026-01-01T00:00:00.000Z',
      operation: 'resource_update',
      target: 'mod/fieldTypes/a',
      // No parameters: entryToMutationInput rejects the entry.
    };

    const error = await executeModuleReplays(checkout, [
      {
        modulePrefix: 'mod',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        seals: [
          {
            seal: {
              from: '1.0.0',
              to: '2.0.0',
              fileName: formatSealFileName('1.0.0', '2.0.0'),
            },
            entries: [malformed],
            skipped: { retired: [], unknown: [], foreign: [] },
          },
        ],
      },
    ]).catch((e) => e);

    expect(error).toBeInstanceOf(ModuleReplayFailedError);
    expect(error.sequence).toBe(1);
    expect(error.input).toBeUndefined();
    expect(error.details).not.toHaveProperty('mutation');
    expect(error.detail).not.toContain('mutation:');
    expect(applySpy).not.toHaveBeenCalled();
  });
});

describe('ModuleValidationFailedError', () => {
  it('carries a per-module replay summary mapped from the executed steps', () => {
    const steps: ReplayStep[] = [
      {
        modulePrefix: 'dep',
        fromVersion: '1.0.0',
        toVersion: '2.0.0',
        seals: [],
      },
      {
        modulePrefix: 'root',
        fromVersion: '2.1.0',
        toVersion: '3.0.0',
        seals: [],
      },
    ];

    const error = new ModuleValidationFailedError('some validation', steps);

    expect(error.name).toBe('ModuleValidationFailedError');
    expect(error.validationErrors).toBe('some validation');
    expect(error.steps).toEqual([
      { modulePrefix: 'dep', fromVersion: '1.0.0', toVersion: '2.0.0' },
      { modulePrefix: 'root', fromVersion: '2.1.0', toVersion: '3.0.0' },
    ]);
    expect(error.message).toBe(
      'The module update failed. The project fails validation after it. The project may be partly updated.',
    );
    expect(error.details).toEqual({
      validationErrors: 'some validation',
      steps: error.steps,
    });
    expect(error.detail).toContain('some validation');
    expect(error.detail).toContain('replayed dep 1.0.0 → 2.0.0');
    expect(error.detail).toContain('replayed root 2.1.0 → 3.0.0');
  });

  it('says no changes were kept once rolled back', () => {
    const error = new ModuleValidationFailedError(
      "Card 'a' is invalid\nCard 'b' is invalid\n",
      [],
    );
    error.markRolledBack();

    expect(error.message).toBe(
      'The module update failed. The project fails validation after it. No changes were kept.',
    );
    expect(error.detail).toContain("Card 'b' is invalid");
  });

  it("keeps a '$' of the message as it is in the stack", () => {
    const error = new ModuleReplayFailedError(
      'mod',
      'seal.json',
      1,
      new DHValidationError("Value '$&' is not allowed"),
    );
    error.markRolledBack();

    expect(error.stack?.split('\n')[0]).toBe(`${error.name}: ${error.message}`);
  });
});
