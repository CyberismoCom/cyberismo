// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  ChangeSetActivity,
  CommitIdentity,
  Notice,
  PolicyCheckFailure,
  QuestionId,
  SlotId,
  Step,
  StopChoice,
  UpdateCounts,
  UpdateProgress,
  UpdateResult,
} from '@cyberismo/model';
import {
  Classifier,
  failureReason,
  failureText,
  missingOf,
  newLogicErrors,
  newPolicyFailures,
  newValidationErrors,
  opSummary,
  policyFailures,
  replayNotices,
  SlotReader,
  transitionOf,
  type OpStatus,
} from '../../domain/changesets/index.js';
import type { StepJournal } from '../../infra/changesets/step-journal.js';
import {
  changeSetBranch,
  type ChangeSetStore,
  type RebuildJournal,
} from '../../infra/changesets/store.js';
import { GitHistory } from '../../infra/git/git-history.js';
import { GitManager } from '../../infra/git/git-manager.js';
import { GitRepository } from '../../infra/git/git-repository.js';
import { runWithCommitContext } from '../../infra/tx/commit-context.js';
import { SYSTEM_ACTOR, type WriteFrame } from '../../infra/tx/tx-record.js';
import {
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
} from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { ChangeSetBinding } from '../../state/checkout/change-set-binding.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import {
  migrateProject,
  schemaVersionOf,
} from '../directory/migrate-project.js';
import { replayingWorkspace, type Workspace } from '../workspace.js';
import { dispatch } from './dispatch.js';
import { putBackOnBranch } from './put-back.js';
import { ReplayContext, type ReplayedOp } from './replay-context.js';
import { previousRef } from './retire.js';

const logger = () => getChildLogger({ module: 'rebuild' });

/** The checked steps of a changeset, and the head they end at. */
export interface CheckedSteps {
  /** Head of the branch. */
  head: string;
  /** Every step from the base to the head, oldest first. */
  steps: Step[];
}

/** How a changeset is rebuilt. */
export interface RebuildOptions {
  /** Commit that the changeset's history starts from. */
  base: string;
  /** Commit to make the changeset's steps again on. */
  onto: string;
  /** What the rebuild is for; writes are refused as busy with it. */
  mode: Extract<ChangeSetActivity, 'update' | 'revert'>;
  /** Who rebuilds; the event at the end of the rebuild is theirs. */
  actor: ActorRef;
  /**
   * Gives the ids of the ops to leave out from the checked steps. It is
   * called once writes to the changeset have ended, so that what it reads
   * cannot change before the rebuild. It may throw to refuse the rebuild
   * before it starts.
   */
  drop?: (checked: CheckedSteps) => Promise<Iterable<string>>;
  /** Answers to the questions of earlier rounds, by question id. */
  decisions?: Record<QuestionId, StopChoice>;
  /**
   * Where the rebuild keeps its journal, the answers between rounds and the
   * changeset's record. Without one, it keeps none of them. Call holding
   * the store's turn.
   */
  store?: ChangeSetStore;
  /**
   * The project's checkout: the validation and logic errors the changeset
   * adds to it are reported. Without one, none are looked for.
   */
  main?: Checkout;
  /**
   * Told how far the rebuild is: once writes to the changeset have ended
   * and its steps are known, and before each step.
   */
  onProgress?: (progress: UpdateProgress) => void;
  /**
   * The steps, checked already, when the worktree was put on `onto` before
   * its checkout could open: one left on an older schema cannot.
   */
  prepared?: CheckedSteps;
}

// What the steps of one rebuild did.
interface Tally {
  counts: UpdateCounts;
  skipped: Extract<UpdateResult, { status: 'updated' }>['skipped'];
  alreadyInProject: string[];
  notices: Notice[];
}

// A failure that no question covers: the rebuild stops with it.
class RebuildFailure extends Error {}

// A stop path that did not end, or a commit point cut short after the
// branch moved: the worktree may be off its branch, and the checkout may
// hold what the rebuild made, so writes stay refused until a recovery.
class RebuildStopError extends Error {}

// What runs one rebuild needs.
interface Rebuild {
  checkout: Checkout;
  binding: ChangeSetBinding;
  history: GitHistory;
  branch: string;
  token: symbol;
  options: RebuildOptions;
  /**
   * Whether a stop keeps the changes in the worktree that no write made:
   * not while a migration of the worktree is cut short. The stop then
   * saves them under the recovered ref, with the files the migration half
   * made, which cannot be told apart from them, and drops them.
   */
  keepEdits: boolean;
}

/** What a changeset's worktree and branch hold, from its base to its head. */
export interface StepScan extends CheckedSteps {
  /** The branch checked out; unset on a detached HEAD. */
  branch?: string;
  /** Whether the project has edits in the worktree that are not committed. */
  dirty: boolean;
  /** The files with those edits, relative to the project, sorted. */
  files: string[];
  /** The commits that no step records, oldest first. */
  unrecorded: string[];
  /**
   * The last commit before the first one that no step records; the base,
   * when that is the first.
   */
  lastRecorded: string;
}

/**
 * Reads the steps of a changeset's commits, from its base to the head of
 * its branch, and what was not made through Cyberismo: edits in the
 * worktree, and commits that no step records. A write commits the
 * project's files alone, so a commit that changes a file outside the
 * project was not made through Cyberismo. When the branch does not start
 * from `base`, its head is the one unrecorded commit. Needs no checkout, so
 * it works on a worktree that cannot be opened.
 * @param path The project's folder in the changeset's worktree.
 * @param journal The changeset's step files.
 * @param id The changeset.
 * @param base Commit the changeset's history starts from.
 */
export async function scanSteps(
  path: string,
  journal: StepJournal,
  id: string,
  base: string,
): Promise<StepScan> {
  const history = new GitHistory(path);
  const status = await new GitManager(path).worktreeStatus();
  const head = await history.resolveRef(changeSetBranch(id));
  const steps: Step[] = [];
  const unrecorded: string[] = [];
  let lastRecorded = base;
  if (!(await history.isAncestor(base, head))) {
    unrecorded.push(head);
  } else {
    const outside = new Set(await history.commitsOutsideProject(base, head));
    for (const commit of await history.commits(base, head)) {
      const step = outside.has(commit) ? undefined : await journal.step(commit);
      if (!step) {
        unrecorded.push(commit);
        continue;
      }
      steps.push(step);
      if (unrecorded.length === 0) {
        lastRecorded = commit;
      }
    }
  }
  return { ...status, head, steps, unrecorded, lastRecorded };
}

/**
 * Checks that every commit of a changeset, from its base to the head of
 * its branch, was made through Cyberismo, and reads their steps. Needs no
 * checkout, so it works on a worktree that cannot be opened.
 * @param path The project's folder in the changeset's worktree.
 * @param journal The changeset's step files.
 * @param id The changeset.
 * @param base Commit the changeset's history starts from.
 * @throws ChangeSetUnrecordedError if the worktree has edits, or the branch
 *   has commits, that no step records, or does not start from `base`.
 * @throws Error if the worktree is off its branch.
 */
export async function checkedSteps(
  path: string,
  journal: StepJournal,
  id: string,
  base: string,
): Promise<CheckedSteps> {
  const scan = await scanSteps(path, journal, id, base);
  const unrecorded = unrecordedIn(id, scan);
  if (unrecorded) {
    throw unrecorded;
  }
  return { head: scan.head, steps: scan.steps };
}

/**
 * What a scanned changeset has that no step records, as the error that
 * refuses to rebuild or merge it.
 * @param id The changeset.
 * @param scan What its worktree and branch hold.
 * @returns undefined when every change was made through Cyberismo.
 * @throws Error if the worktree is off its branch.
 */
export function unrecordedIn(
  id: string,
  scan: StepScan,
): ChangeSetUnrecordedError | undefined {
  const branch = changeSetBranch(id);
  if (scan.branch !== branch) {
    throw new Error(`The changeset is not on its branch '${branch}'`);
  }
  return scan.dirty || scan.unrecorded.length > 0
    ? new ChangeSetUnrecordedError(id, {
        dirty: scan.dirty,
        files: scan.files,
        commits: scan.unrecorded,
      })
    : undefined;
}

/**
 * Rebuilds a changeset: checks out a commit without a branch in the
 * changeset's worktree, makes the changeset's steps again on it through the
 * public API, with their original actor, author, time and time zone, and
 * then moves the changeset's branch to the result in one ref update. When
 * nothing differs, the rebuilt commits have the trees of the original ones.
 *
 * Each op is first classified from git (see Classifier): what the project
 * changed after the base asks a question, an op that builds on a skipped
 * one is skipped with it, and an op whose change the project has made too
 * is left out. An unanswered question about a transition or a change is
 * probed: its ops are made as if it were answered 'apply', so that 'apply'
 * is offered only when nothing refuses it. A step whose op fails, for a
 * reason a user can answer, is made again without that op.
 *
 * Writes to the changeset are refused as busy while it runs. If a question
 * is left, or an op fails for another reason, the branch is not moved, the
 * worktree is put back on the branch, and the step files of the rebuilt
 * commits are removed: the changeset is byte for byte as it was. All the
 * questions of the round are returned at once, in log order.
 * @param checkout Checkout of the changeset.
 * @param options What to rebuild onto, and what to leave out.
 * @returns 'updated' with the new head; 'stopped' with the questions;
 *   'failed' with a message that holds no paths.
 * @throws ChangeSetBusyError if something else holds the changeset.
 * @throws ChangeSetUnrecordedError if the changeset has edits or commits
 *   that no step records, or does not start from `base`.
 * @throws Error if the worktree could not be put back on the branch, or the
 *   rebuild could not be finished after the branch moved; writes to the
 *   changeset are then refused as busy until it is recovered.
 */
export async function rebuild(
  checkout: Checkout,
  options: RebuildOptions,
): Promise<UpdateResult> {
  const binding = checkout.changeSet;
  if (!binding) {
    throw new Error('Only the checkout of a changeset can be rebuilt');
  }
  const token = Symbol(options.mode);
  // Writes that run now end first; later ones are refused.
  await checkout.lock.exclusive(async () => {
    if (binding.gate) {
      throw new ChangeSetBusyError(binding.id, binding.gate.doing);
    }
    binding.gate = { token, doing: options.mode };
  });
  let lift = true;
  try {
    return await rebuildHeld({
      checkout,
      binding,
      history: new GitHistory(checkout.basePath),
      branch: changeSetBranch(binding.id),
      token,
      options,
      keepEdits: true,
    });
  } catch (error) {
    lift = !(error instanceof RebuildStopError);
    throw error;
  } finally {
    if (lift) {
      binding.rebuilding = false;
      binding.gate = undefined;
    }
  }
}

async function rebuildHeld(run: Rebuild): Promise<UpdateResult> {
  const { checkout, binding, history, options } = run;
  const { store } = options;
  // Files a step whose commit landed before its file did: the write that
  // made it failed after its commit. The gate drained every write, so no
  // write's pending step is in flight.
  if (!options.prepared) {
    await binding.journal.adoptPending(history);
  }
  const { head: oldHead, steps: allSteps } =
    options.prepared ??
    (await checkedSteps(
      checkout.basePath,
      binding.journal,
      binding.id,
      options.base,
    ));
  const drop = new Set(
    (await options.drop?.({ head: oldHead, steps: allSteps })) ?? [],
  );
  // A migration made by a rebuild is made again by every rebuild
  const steps = allSteps.filter(
    (step) => !step.ops.every((op) => op.kind === 'system.migrate'),
  );
  options.onProgress?.({ step: 0, steps: steps.length });
  const journal: RebuildJournal = {
    v: 1,
    oldHead,
    base: options.base,
    onto: options.onto,
    mode: options.mode,
    startedAt: new Date().toISOString(),
  };
  const policyBefore =
    options.mode === 'update' && !options.prepared
      ? await policyFailures(checkout)
      : undefined;
  const tally: Tally = {
    counts: {
      replayed: 0,
      asRecorded: 0,
      alreadyInProject: 0,
      applied: 0,
      skipped: 0,
    },
    skipped: [],
    alreadyInProject: [],
    notices: [],
  };
  const saved = store ? await store.decisions(binding.id) : {};
  let classifier: Classifier | undefined;
  let problems = { validation: [] as string[], logic: [] as string[] };
  let policyChecks: PolicyCheckFailure[] = [];

  binding.rebuilding = true;
  await store?.saveRebuild(binding.id, journal);
  try {
    classifier = new Classifier({
      steps,
      ...(await readers(history, options.base, options.onto, oldHead, steps)),
      drop,
      given: options.decisions ?? {},
      saved,
      actor: options.actor,
    });
    await checkout.lock.exclusive(async () => {
      await refuseEdits(run);
      await checkout.git.checkoutDetached(options.onto);
      await migrateOldSchema(run);
      await checkout.reload();
    });
    for (const [at, step] of steps.entries()) {
      options.onProgress?.({
        step: at,
        steps: steps.length,
        op: opSummary(step, step.ops[0], classifier.titleOf),
      });
      await replayStep(run, step, at, classifier, tally);
    }
    if (classifier.stopped) {
      const questions = await classifier.openQuestions(history);
      await refuseEdits(run);
      await stopRound(run, { ...saved, ...classifier.used });
      return {
        status: 'stopped',
        questions,
        progress: {
          steps: steps.length,
          ops: steps.reduce((sum, step) => sum + step.ops.length, 0),
        },
      };
    }
    if (options.main) {
      problems = {
        validation: await newValidationErrors(checkout, options.main),
        logic: await newLogicErrors(checkout, options.main),
      };
    }
    if (policyBefore) {
      policyChecks = newPolicyFailures(
        policyBefore,
        await policyFailures(checkout),
      );
    }
    await refuseEdits(run);
    journal.done = {
      skipped: tally.skipped,
      used: Object.keys(classifier.used),
      notices: tally.notices,
    };
    await store?.saveRebuild(binding.id, journal);
    try {
      await checkout.git.moveBranchHere(run.branch, oldHead);
    } catch (error) {
      logger().warn(
        { error, branch: run.branch },
        'Branch moved during a rebuild',
      );
      throw new RebuildFailure(
        'The changeset changed while it was rebuilt; try again',
      );
    }
  } catch (error) {
    try {
      await stopRound(run, { ...saved, ...(classifier?.used ?? {}) });
    } catch (stopError) {
      logger().error({ error, stopError }, 'Could not stop a rebuild');
      throw new RebuildStopError('Could not stop a rebuild of the changeset', {
        cause: stopError,
      });
    }
    if (error instanceof RebuildFailure) {
      return { status: 'failed', message: error.message };
    }
    throw error;
  }

  // The branch has moved: from here on, the rebuild is done.
  const head = await history.headCommit();
  try {
    if (store) {
      await finishRebuild(store, checkout.basePath, binding.id, journal);
    } else {
      await binding.journal.prune(await history.commits(options.onto, head));
    }
  } catch (error) {
    logger().error({ error }, 'Could not finish a rebuild');
    throw new RebuildStopError('Could not finish a rebuild of the changeset', {
      cause: error,
    });
  }
  binding.rebuilding = false;
  // This pushes the moved branch, which the rebuild's writes did not
  await tellReload(run);
  return {
    status: 'updated',
    base: options.onto,
    head,
    replayed: tally.counts.replayed,
    skipped: tally.skipped,
    alreadyInProject: tally.alreadyInProject,
    notices: tally.notices,
    counts: tally.counts,
    problems,
    policyChecks,
  };
}

// Readers of the slots at the base, at the commit rebuilt onto and at the
// head, with what the classification of `steps` reads loaded.
async function readers(
  history: GitHistory,
  base: string,
  onto: string,
  head: string,
  steps: Step[],
): Promise<{ base: SlotReader; onto: SlotReader; head: SlotReader }> {
  const slots = new Set<SlotId>();
  const cards = new Set<string>();
  for (const op of steps.flatMap((step) => step.ops)) {
    for (const slot of [...op.reads, ...op.writes]) slots.add(slot);
    for (const key of [...op.cards, ...op.creates]) {
      cards.add(key);
      slots.add(`card:${key}:state`);
    }
  }
  const at = async (ref: string) => {
    const reader = await SlotReader.at(history, ref);
    await reader.load(slots, cards);
    return reader;
  };
  const baseReader = await at(base);
  return {
    base: baseReader,
    onto: onto === base ? baseReader : await at(onto),
    head: head === base ? baseReader : await at(head),
  };
}

// Makes one step again, as one write. An op that fails for a reason a
// question covers is left out, and the step is classified and made again
// without it.
async function replayStep(
  run: Rebuild,
  step: Step,
  stepIndex: number,
  classifier: Classifier,
  tally: Tally,
) {
  const { checkout, history, token } = run;
  let ws: Workspace | undefined;
  for (;;) {
    const statuses = classifier.classifyStep(step, stepIndex);
    const status = (id: string) => statuses.get(id)!;
    const ops = step.ops.filter((op) => {
      const kind = status(op.id).kind;
      return kind === 'run' || kind === 'probe';
    });
    const replays: ReplayedOp[] = ops.map((original) => ({
      original,
      fresh: [],
      unused: [],
    }));
    if (ops.length > 0) {
      ws ??= replayingWorkspace(
        checkout,
        step.actor,
        step.identity ?? (await authorOf(history, step)),
        token,
      );
      const replaying = ws;
      let failed: ReplayedOp | undefined;
      try {
        await runWithCommitContext(
          { at: new Date(step.at), timeZone: step.timeZone },
          () =>
            replaying.atomic(async () => {
              for (const replay of replays) {
                failed = replay;
                await ReplayContext.run(step.id, replay, () =>
                  dispatch(replaying, replay.original, history),
                );
              }
              failed = undefined;
            }, step.message),
        );
      } catch (error) {
        classifier.rollback();
        // A change made by hand meanwhile stops the rebuild, and is kept
        if (error instanceof ChangeSetUnrecordedError) {
          throw error;
        }
        const reason = failureReason(error);
        const message = failureText(error, checkout.basePath);
        if (!reason) {
          logger().warn({ error, step: step.id }, 'A step failed in a rebuild');
          throw new RebuildFailure(message);
        }
        // A failure after the ops ran, such as a logic refusal of the
        // commit, is no one op's: the whole step is the question.
        if (failed) {
          const op = failed.original;
          const transition = transitionOf(checkout, op);
          const missing = reason === 'missing' ? missingOf(error) : undefined;
          classifier.fail(op, status(op.id), {
            reason,
            message,
            ...(transition && { transition }),
            ...(missing && { missing }),
          });
        } else {
          classifier.failStep(step, { reason, message });
        }
        continue;
      }
    }
    classifier.commit();
    for (const { original, replayed, fresh, unused } of replays) {
      tally.notices.push(
        ...replayNotices(original, replayed ?? original, {
          fresh,
          unused: unused.flatMap((entry) => entry.keys),
        }),
      );
    }
    for (const op of step.ops) count(tally, op.id, status(op.id));
    return;
  }
}

// Counts what became of an op.
function count(tally: Tally, op: string, status: OpStatus) {
  const { counts } = tally;
  switch (status.kind) {
    case 'run':
    case 'probe':
      counts.replayed++;
      if (status.kind === 'run' && status.applied) counts.applied++;
      else counts.asRecorded++;
      break;
    case 'converged':
      counts.alreadyInProject++;
      tally.alreadyInProject.push(op);
      break;
    case 'skip':
      if (status.why !== 'reverted') counts.skipped++;
      tally.skipped.push({
        op,
        why: status.why,
        ...(status.on !== undefined && { on: status.on }),
      });
      break;
  }
}

// The author of a step's original commit, for a step recorded without one:
// git took it from its environment then, which may differ now.
async function authorOf(
  history: GitHistory,
  step: Step,
): Promise<CommitIdentity | undefined> {
  const commits = await history.log(step.parent, step.commit);
  return commits.find((commit) => commit.hash === step.commit)?.author;
}

// Migrates a project checked out on an older schema, and commits that as a
// step of the system. The project's own head is on the current schema,
// unless it was migrated without a commit; a rebuild derives this step
// again each time, and never makes it again.
async function migrateOldSchema(run: Rebuild) {
  const { checkout, binding, history } = run;
  const from = await schemaVersionOf(checkout.basePath);
  if (from === undefined || from >= SCHEMA_VERSION) {
    return;
  }
  // Cut short, the migration leaves files that a stop saves and drops
  run.keepEdits = false;
  await migrateProject(checkout.basePath);
  const message = `Migrate changeset to schema ${SCHEMA_VERSION}`;
  const parent = await history.headCommit();
  const at = new Date();
  await binding.journal.prepare({
    v: 1,
    id: randomUUID(),
    parent,
    actor: SYSTEM_ACTOR,
    at: at.toISOString(),
    timeZone: 'UTC',
    message,
    schemaVersion: SCHEMA_VERSION,
    ops: [
      {
        v: 1,
        id: randomUUID(),
        kind: 'system.migrate',
        args: [from, SCHEMA_VERSION],
        cards: [],
        reads: [],
        writes: [],
        creates: [],
        keyTape: [],
        observed: { updated: [], removed: [] },
      },
    ],
  });
  const commit = await checkout.git.commit(message, undefined, undefined, {
    authorDate: { at, timeZone: 'UTC' },
  });
  if (commit) {
    await binding.journal.commit(commit);
  } else {
    await binding.journal.abort();
  }
  run.keepEdits = true;
}

// Refuses to go on when the worktree has changes that no write made: they
// were made by hand while the rebuild ran. A write that holds the gate is
// refused over them too, so none is taken into a rebuilt commit; the stop
// keeps them, and they block the changeset as any such change does.
async function refuseEdits(run: Rebuild) {
  const { dirty, files } = await run.checkout.git.worktreeStatus();
  if (dirty) {
    throw new ChangeSetUnrecordedError(run.binding.id, {
      dirty,
      files,
      commits: [],
    });
  }
}

// Tells the checkout's listeners to read it again, unless changes made by
// hand are in the worktree: the write that tells them is refused then, and
// the changeset is blocked until they are dropped.
async function tellReload(run: Rebuild) {
  try {
    await announceReload(run.checkout, {
      actor: run.options.actor,
      pass: run.token,
    });
  } catch (error) {
    if (!(error instanceof ChangeSetUnrecordedError)) {
      throw error;
    }
    logger().warn(
      { id: run.binding.id, files: error.details?.files },
      'A changeset has changes made by hand after a rebuild',
    );
  }
}

// Puts the worktree back on the branch, which never moved, drops the step
// files of the commits the rebuild made, keeps the answers given so far,
// and re-reads the checkout. Changes in the worktree that no write made
// were made by hand while the rebuild ran: they are kept in the worktree;
// or, when a migration was cut short, saved under the recovered ref with
// the files it half made, which the worktree on its branch cannot keep.
async function stopRound(
  run: Rebuild,
  decisions: Parameters<ChangeSetStore['saveDecisions']>[1],
) {
  const { checkout, binding, history, branch, options } = run;
  await checkout.lock.exclusive(async () => {
    if (run.keepEdits) {
      await checkout.git.forceCheckoutKeepingEdits(branch);
    } else {
      await putBackOnBranch(checkout.git, checkout.basePath, {
        id: binding.id,
        branch,
      });
    }
    await checkout.reload();
  });
  await binding.journal.prune(
    await history.commits(options.base, await history.headCommit()),
  );
  if (options.store) {
    await options.store.saveDecisions(binding.id, decisions);
    await options.store.removeRebuild(binding.id);
  }
  binding.rebuilding = false;
  await tellReload(run);
}

/**
 * Finishes a rebuild whose branch has moved: the changeset now starts from
 * the commit it was rebuilt onto, the ops left out are logged, the answers
 * are dropped (after a revert, only those it used: the answers to an
 * update that stopped hold for its next round), what the rebuild did
 * differently from the original writes is kept for the review (an update
 * replaces what was kept, a revert adds to it), the old head is kept
 * under the 'previous' ref, with a
 * reflog, and the step files of the replaced history are removed. Its
 * journal goes last, so a recovery can do this again. Call holding the
 * store's turn.
 * @param store The changeset's store.
 * @param path The project's folder in the changeset's worktree.
 * @param id The changeset.
 * @param journal The rebuild's journal.
 */
export async function finishRebuild(
  store: ChangeSetStore,
  path: string,
  id: string,
  journal: RebuildJournal,
): Promise<void> {
  const history = new GitHistory(path);
  const now = new Date().toISOString();
  const record = await store.record(id);
  if (record && journal.mode === 'update') {
    await store.saveRecord({ ...record, base: journal.onto, updatedAt: now });
  }
  // The log is appended to once, also when a recovery does this again
  if (journal.done && !journal.done.logged) {
    await store.appendDropped(
      id,
      journal.done.skipped.map((skipped) => ({
        ...skipped,
        onto: journal.onto,
        at: now,
      })),
    );
    await store.saveRebuild(id, {
      ...journal,
      done: { ...journal.done, logged: true },
    });
  }
  if (journal.mode === 'update') {
    await store.saveDecisions(id, {});
  } else {
    const decisions = await store.decisions(id);
    for (const question of journal.done?.used ?? []) {
      delete decisions[question];
    }
    await store.saveDecisions(id, decisions);
  }
  if (journal.done) {
    const kept = journal.mode === 'update' ? [] : await store.notices(id);
    await store.saveNotices(
      id,
      withoutRepeats([...kept, ...(journal.done.notices ?? [])]),
    );
  }
  await new GitRepository(path).updateRef(
    previousRef(id),
    journal.oldHead,
    undefined,
    `Rebuild onto ${journal.onto}`,
  );
  const head = await history.resolveRef(changeSetBranch(id));
  await store.journal(id).prune(await history.commits(journal.onto, head));
  await store.removeRebuild(id);
}

// The notices, each once, in the order they come, so that a recovery that
// finishes a revert a second time does not add its notices twice.
function withoutRepeats(notices: Notice[]): Notice[] {
  const seen = new Set<string>();
  return notices.filter((notice) => {
    const key = JSON.stringify([notice.kind, notice.opId, notice.cards]);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * Tells a changeset checkout's listeners to read it again, with an empty
 * write whose event has the cause 'update': what they read before may be
 * gone, after a rebuild or after its files were put back. Like every write
 * that is not part of a rebuild, it pushes the branch in the background
 * when the checkout pushes its writes.
 * @param checkout Checkout of the changeset.
 * @param frame Who writes; with the pass of what holds the changeset, if
 *   something does.
 */
export async function announceReload(
  checkout: Checkout,
  frame: WriteFrame,
): Promise<void> {
  await checkout.lock.write(frame, async () => {
    const tx = checkout.lock.currentTx();
    if (tx) {
      tx.cause = 'update';
    }
  });
}
