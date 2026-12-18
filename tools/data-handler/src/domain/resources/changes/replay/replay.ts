// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import semver from 'semver';

import { ProjectPaths } from '../../../../infra/paths/project-paths.js';
import {
  DomainError,
  WriteFailedError,
} from '../../../../shared/exceptions/index.js';
import { ResourceMutations } from '../resource-mutations.js';
import {
  checkLinearity,
  computeChain,
} from '../../../../infra/replay-log/chain.js';
import { entryToMutationInput } from './convert.js';
import { listSealFiles } from '../../../../infra/replay-log/seal-files.js';
import { resourceName } from '../../../../shared/utils/resource-utils.js';

import {
  CONFIGURATION_OPERATIONS,
  RETIRED_OPERATIONS,
} from '../../../../infra/replay-log/configuration-logger.js';

import type { ConfigurationLogEntry } from '../../../../infra/replay-log/configuration-logger.js';
import type { ModuleInstallation, ResolvedModule } from './module-types.js';
import type { ModuleUpdateResult, MutationInput } from '@cyberismo/model';
import type { Checkout } from '../../../../state/checkout/checkout.js';
import type { SealFile } from '../../../../infra/replay-log/seal-files.js';

/** A reason one module's update cannot be replayed safely. */
export interface ReplayConflict {
  modulePrefix: string;
  kind: 'non_linear' | 'downgrade' | 'chain_gap' | 'split_workflow_ownership';
  detail: string;
}

/** One seal's worth of replayable log entries, in file order. */
export interface ReplaySeal {
  seal: SealFile;
  entries: ConfigurationLogEntry[];
  /**
   * Operations of entries skipped rather than replayed. A seal is an
   * immutable record of what a published version did, so the reader
   * accommodates entries it cannot act on: `retired` ones no build applies,
   * `unknown` ones a newer build may, `foreign` ones (by target) that name
   * a resource outside the module.
   */
  skipped: { retired: string[]; unknown: string[]; foreign: string[] };
}

/** The replay work for one module update, seals ascending by version. */
export interface ReplayStep {
  /** The module's resolved (post-update) prefix. */
  modulePrefix: string;
  fromVersion: string;
  toVersion: string;
  seals: ReplaySeal[];
}

/**
 * Thrown by {@link planModuleReplays} when one or more modules cannot be
 * replayed. All conflicts across all modules are collected first so the
 * user sees every problem at once; planning never touches the project,
 * so nothing needs to be rolled back.
 */
export class ModuleReplayConflictError extends DomainError {
  readonly code = 'conflict';
  constructor(readonly conflicts: ReplayConflict[]) {
    const lines = conflicts.map(
      (c) => `  - module '${c.modulePrefix}' (${c.kind}): ${c.detail}`,
    );
    super(
      `Module update blocked by ${conflicts.length} migration conflict(s):\n` +
        `${lines.join('\n')}\n` +
        `No files were changed.`,
    );
    this.name = 'ModuleReplayConflictError';
  }
}

/**
 * Thrown by {@link executeModuleReplays} on the first entry whose
 * conversion or apply fails. By this point module files have already been
 * overwritten and earlier cascades have run; with autocommit the write is
 * rolled back. The message has the cause's text only when the cause is a
 * DomainError, whose message is meant for users. Where the replay stopped
 * is in the details and the 'detail' text, and what failed in the cause,
 * which stays off the wire.
 */
export class ModuleReplayFailedError extends WriteFailedError {
  readonly code = 'replay-failed';
  /** What the update did before the replay failed (skipped replays). */
  result?: ModuleUpdateResult;
  constructor(
    readonly modulePrefix: string,
    readonly sealFileName: string,
    /** 1-based position of the failing entry within its seal file. */
    readonly sequence: number,
    cause: unknown,
    /** The converted mutation; undefined when the conversion itself failed. */
    readonly input?: MutationInput,
  ) {
    const reason =
      cause instanceof DomainError
        ? `: ${cause.message.replace(/\.$/, '')}`
        : '';
    super(`Updating module '${modulePrefix}' failed${reason}.`, { cause });
    this.detail =
      `Replaying seal '${sealFileName}', entry ${sequence}` +
      `${input ? `, mutation: ${JSON.stringify(input)}` : ''}: ` +
      `${cause instanceof Error ? cause.message : String(cause)}`;
    this.details = {
      module: modulePrefix,
      seal: sealFileName,
      entry: sequence,
      ...(input && { mutation: input }),
    };
    this.name = 'ModuleReplayFailedError';
  }
}

/**
 * Thrown by the module-update transaction when the project fails
 * validation after replays ran. The module update and its replays have
 * been applied to disk; with autocommit the write is rolled back. The
 * message says how many validation errors there are; the errors and the
 * replays that ran are in the details and the 'detail' text.
 */
export class ModuleValidationFailedError extends WriteFailedError {
  // Not the user's input: the update left the project invalid.
  readonly code = 'replay-failed';
  /** Summary of the replay chains that ran before validation failed. */
  readonly steps: {
    modulePrefix: string;
    fromVersion: string;
    toVersion: string;
  }[];

  constructor(
    readonly validationErrors: string,
    executedSteps: ReplayStep[],
    /** What the update did before validation failed. */
    readonly result?: ModuleUpdateResult,
  ) {
    super('The module update failed. The project fails validation after it.');
    const steps = executedSteps.map(
      ({ modulePrefix, fromVersion, toVersion }) => ({
        modulePrefix,
        fromVersion,
        toVersion,
      }),
    );
    const summary = steps.map(
      (s) => `  replayed ${s.modulePrefix} ${s.fromVersion} → ${s.toVersion}`,
    );
    this.detail = [
      'The project failed validation after the update:',
      validationErrors,
      ...summary,
    ].join('\n');
    this.steps = steps;
    this.details = { validationErrors, steps };
    this.name = 'ModuleValidationFailedError';
  }
}

/**
 * Plan the replay chains for a module update.
 *
 * Installed and resolved modules are correlated by name, which is the
 * module's prefix and therefore its identity: it cannot change between
 * versions, but the source location can (a module that moves git host is
 * still the same module). An installed entry with no counterpart among the
 * resolved names is treated as a bootstrap.
 *
 * Seal CONTENTS are read here, from each module's STAGED tree: applying
 * the staged modules moves the staged folder away (rename swap), so the
 * files are gone by execution time. A malformed seal line is a strict
 * plan-time error (not a conflict): planning precedes any disk change, so
 * aborting is the safe direction.
 *
 * The resolver yields roots before their transitive dependencies (BFS);
 * steps are produced in REVERSE resolved order so dependencies tend to
 * replay before their dependents. This is a heuristic, not a topological
 * sort: a dependency shared between siblings can replay after one of
 * them. Safe because cross-module migrations commute (the one exception
 * is refused, see {@link detectSplitWorkflowOwnership}).
 *
 * Skips (no step, no conflict): module not installed before, installed or
 * resolved version unknown, version unchanged, or no seal covers the range.
 *
 * @throws ModuleReplayConflictError aggregating every conflicted module.
 * @throws Error on a malformed seal line (module, seal and line are named).
 */
export async function planModuleReplays(
  resolved: ResolvedModule[],
  installedBefore: ModuleInstallation[],
): Promise<ReplayStep[]> {
  const installedByName = new Map<string, ModuleInstallation>();
  for (const installation of installedBefore) {
    installedByName.set(installation.name, installation);
  }

  const conflicts: ReplayConflict[] = [];
  const steps: ReplayStep[] = [];

  for (const entry of [...resolved].reverse()) {
    const modulePrefix = entry.declaration.name;
    const installed = installedByName.get(modulePrefix);
    if (!installed?.version) continue; // bootstrap: nothing to replay
    const to = entry.version;
    if (to === undefined) continue;
    const from = installed.version;
    if (semver.eq(from, to)) continue;
    if (semver.gt(from, to)) {
      conflicts.push({
        modulePrefix,
        kind: 'downgrade',
        detail: `installed version ${from} is newer than target version ${to}`,
      });
      continue;
    }

    const installedSeals = await listSealFiles(
      join(installed.path, 'migrations'),
    );
    const stagedMigrations = new ProjectPaths(entry.stagedPath)
      .migrationLogFolder;
    const targetSeals = await listSealFiles(stagedMigrations);

    const missing = checkLinearity(installedSeals, targetSeals);
    if (missing.length > 0) {
      conflicts.push({
        modulePrefix,
        kind: 'non_linear',
        detail: `target tree is missing installed seal(s): ${missing.join(', ')}`,
      });
      continue;
    }

    let chain: SealFile[];
    try {
      chain = computeChain(targetSeals, from, to);
    } catch (error) {
      conflicts.push({
        modulePrefix,
        kind: 'chain_gap',
        detail: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (chain.length === 0) continue;

    const seals: ReplaySeal[] = [];
    for (const seal of chain) {
      const { entries, skipped } = await readSealEntries(
        modulePrefix,
        stagedMigrations,
        seal,
      );
      seals.push({ seal, entries, skipped });
    }
    steps.push({ modulePrefix, fromVersion: from, toVersion: to, seals });
  }

  conflicts.push(...detectSplitWorkflowOwnership(steps));

  if (conflicts.length > 0) {
    throw new ModuleReplayConflictError(conflicts);
  }
  return steps;
}

/**
 * Conservative guard for the one cross-module value that is NOT single-owner.
 *
 * A card's `workflowState` is governed jointly by the workflow that owns the
 * state names and the card type that points the card at that workflow. When a
 * workflow-state change (rename/remove) and a card-type workflow change are
 * replayed from DIFFERENT modules in one update, both cascades rewrite the same
 * cards' `workflowState` and the result is order-dependent. Every other
 * cross-module migration commutes (single-writer ownership), so this is the
 * only ordering hazard we refuse.
 *
 * This is the conservative form: it refuses any cross-module pairing of the two
 * entry kinds, without checking that the card type actually references the
 * workflow or that an affected card exists. A precise form is tracked
 * separately. Same-module pairings are safe (replayed in version order) and are
 * not refused.
 */
function detectSplitWorkflowOwnership(steps: ReplayStep[]): ReplayConflict[] {
  const stateChangeModules = new Set<string>();
  const workflowChangeModules = new Set<string>();
  for (const step of steps) {
    for (const { entries } of step.seals) {
      for (const entry of entries) {
        if (isWorkflowStateChange(entry)) {
          stateChangeModules.add(step.modulePrefix);
        } else if (isCardTypeWorkflowChange(entry)) {
          workflowChangeModules.add(step.modulePrefix);
        }
      }
    }
  }

  const conflicts: ReplayConflict[] = [];
  for (const workflowModule of stateChangeModules) {
    for (const cardTypeModule of workflowChangeModules) {
      if (workflowModule === cardTypeModule) continue;
      conflicts.push({
        modulePrefix: cardTypeModule,
        kind: 'split_workflow_ownership',
        detail:
          `module '${cardTypeModule}' changes a card type's workflow while ` +
          `module '${workflowModule}' renames or removes a workflow state in ` +
          `the same update. A card's workflowState is owned jointly by both, ` +
          `so this migration is order-dependent. Update these modules one at a time.`,
      });
    }
  }
  return conflicts;
}

/** A workflow-state migration: a rename ('change') or 'remove' of a
 * state, which rewrites the workflowState of every card in that state. */
function isWorkflowStateChange(entry: ConfigurationLogEntry): boolean {
  if (entry.operation !== 'resource_update') return false;
  if (resourceName(entry.target).type !== 'workflows') return false;
  if (entry.parameters?.key !== 'states') return false;
  const op = entry.parameters?.operation as { name?: string } | undefined;
  return op?.name === 'change' || op?.name === 'remove';
}

/** A card type repointed at a different workflow, which re-maps the
 * workflowState of every card of that type. */
function isCardTypeWorkflowChange(entry: ConfigurationLogEntry): boolean {
  if (entry.operation !== 'resource_update') return false;
  if (resourceName(entry.target).type !== 'cardTypes') return false;
  return entry.parameters?.key === 'workflow';
}

/**
 * Split planned steps by whether their module's apply actually landed
 * (`applyModules` logs-and-continues on per-module failures). Replaying a
 * chain whose module files were never overwritten would cascade renames
 * the installed files do not reflect, so dropped steps must be skipped
 * (and surfaced to the user) by the caller.
 */
export function filterStepsToApplied(
  steps: ReplayStep[],
  appliedModules: string[],
): { executable: ReplayStep[]; dropped: ReplayStep[] } {
  const applied = new Set(appliedModules);
  const executable: ReplayStep[] = [];
  const dropped: ReplayStep[] = [];
  for (const step of steps) {
    (applied.has(step.modulePrefix) ? executable : dropped).push(step);
  }
  return { executable, dropped };
}

/**
 * Execute planned replay chains against the host project.
 *
 * Steps run in plan order (dependencies first), seals ascending within a
 * step, entries in file order. Each entry is converted to a MutationInput
 * and applied with origin `{ kind: 'replay', modulePrefix }`, which runs
 * only the handler cascade and never writes the host's migration log.
 *
 * Cascades write directly to disk; per the applyCascade contract this
 * orchestrator owns cache refreshing. The refresh runs ONCE after all
 * chains complete (not per module) so repeated repopulation is avoided.
 * On failure the refresh is skipped and left to the failed write's error
 * handling.
 *
 * @throws ModuleReplayFailedError on the first failing entry.
 */
export async function executeModuleReplays(
  checkout: Checkout,
  steps: ReplayStep[],
): Promise<void> {
  if (steps.length === 0) return;

  // A card keeps its old type until the (later) rename entry applies.
  const cardTypeRenames = buildCardTypeRenameMap(steps);

  const mutations = new ResourceMutations(checkout);
  for (const step of steps) {
    for (const { seal, entries } of step.seals) {
      for (const [index, entry] of entries.entries()) {
        let input: MutationInput | undefined;
        try {
          input = entryToMutationInput(entry);
          await mutations.apply(input, {
            kind: 'replay',
            modulePrefix: step.modulePrefix,
            cardTypeRenames,
          });
        } catch (error) {
          throw new ModuleReplayFailedError(
            step.modulePrefix,
            seal.fileName,
            index + 1,
            error,
            input,
          );
        }
      }
    }
  }

  // Module trees were overwritten on disk before replay; refresh both caches.
  checkout.resources.changed();
  checkout.resources.changedModules();
  checkout.clearCards();
  await checkout.populateCaches();
}

/** Every card-type rename in the batch (old name -> new). */
function buildCardTypeRenameMap(steps: ReplayStep[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const step of steps) {
    for (const { entries } of step.seals) {
      for (const entry of entries) {
        if (entry.operation !== 'resource_rename') continue;
        if (resourceName(entry.target).type !== 'cardTypes') continue;
        const to = (entry.parameters?.operation as { to?: string } | undefined)
          ?.to;
        if (typeof to === 'string') {
          map.set(entry.target, to);
        }
      }
    }
  }
  return map;
}

async function readSealEntries(
  modulePrefix: string,
  migrationsFolder: string,
  seal: SealFile,
): Promise<Omit<ReplaySeal, 'seal'>> {
  const content = await readFile(
    join(migrationsFolder, seal.fileName),
    'utf-8',
  );
  const lines = content.split('\n');
  const entries: ConfigurationLogEntry[] = [];
  const skipped: ReplaySeal['skipped'] = {
    retired: [],
    unknown: [],
    foreign: [],
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(
        malformedLine(modulePrefix, seal.fileName, i + 1, 'not valid JSON'),
        { cause: error },
      );
    }
    if (!isLogEntry(parsed)) {
      throw new Error(
        malformedLine(
          modulePrefix,
          seal.fileName,
          i + 1,
          'missing operation or target',
        ),
      );
    }
    // An operation this build does not apply is skipped, not fatal. Seals
    // are immutable, so refusing the whole update would strand a consumer on
    // an entry they cannot fix locally. The caller reports the skip.
    if (isRetiredOperation(parsed.operation)) {
      skipped.retired.push(parsed.operation);
      continue;
    }
    if (!isKnownOperation(parsed.operation)) {
      skipped.unknown.push(parsed.operation);
      continue;
    }
    // A module migrates only its own resources; anything else would let a
    // module's log rewrite the host or another module.
    if (parsed.target.split('/')[0] !== modulePrefix) {
      skipped.foreign.push(parsed.target);
      continue;
    }
    entries.push(parsed);
  }
  return { entries, skipped };
}

function malformedLine(
  modulePrefix: string,
  sealFileName: string,
  line: number,
  reason: string,
): string {
  return (
    `Malformed migration log entry in module '${modulePrefix}', ` +
    `seal '${sealFileName}', line ${line}: ${reason}`
  );
}

function isLogEntry(value: unknown): value is ConfigurationLogEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { operation?: unknown }).operation === 'string' &&
    typeof (value as { target?: unknown }).target === 'string'
  );
}

function isKnownOperation(operation: string): boolean {
  return (CONFIGURATION_OPERATIONS as readonly string[]).includes(operation);
}

function isRetiredOperation(operation: string): boolean {
  return (RETIRED_OPERATIONS as readonly string[]).includes(operation);
}
