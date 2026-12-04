// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  ChangeSetActivity,
  CommitIdentity,
  Notice,
  QuestionId,
  RecordedOp,
  Step,
  StopChoice,
  StopQuestion,
  UpdateResult,
} from '@cyberismo/model';
import {
  failureReason,
  opFailureQuestion,
  replayNotices,
  stepFailureQuestion,
} from '../../domain/changesets/index.js';
import { changeSetBranch } from '../../infra/changesets/store.js';
import { GitHistory } from '../../infra/git/git-history.js';
import { GitRepository } from '../../infra/git/git-repository.js';
import { runWithCommitContext } from '../../infra/tx/commit-context.js';
import {
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
} from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { ChangeSetBinding } from '../../state/checkout/change-set-binding.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { Workspace } from '../workspace.js';
import { dispatch } from './dispatch.js';
import { ReplayContext, type ReplayedOp } from './replay-context.js';

const logger = () => getChildLogger({ module: 'rebuild' });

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
  /** Ids of the ops to leave out. */
  drop?: Iterable<string>;
  /** Answers to the questions of earlier rounds, by question id. */
  decisions?: Record<QuestionId, StopChoice>;
}

// What the rounds of one rebuild have found so far.
interface Round {
  replayed: number;
  skipped: Extract<UpdateResult, { status: 'updated' }>['skipped'];
  notices: Notice[];
  questions: StopQuestion[];
}

// A failure that no question covers: the rebuild stops with it.
class RebuildFailure extends Error {}

// A stop path that did not end: the worktree may be off its branch, and the
// checkout may hold what the rebuild made, so writes stay refused.
class RebuildStopError extends Error {}

// What runs one rebuild needs.
interface Rebuild {
  checkout: Checkout;
  binding: ChangeSetBinding;
  history: GitHistory;
  branch: string;
  token: symbol;
  options: RebuildOptions;
}

/**
 * Rebuilds a changeset: checks out a commit without a branch in the
 * changeset's worktree, makes the changeset's steps again on it through the
 * public API, with their original actor, author, time and time zone, and
 * then moves the changeset's branch to the result in one ref update. When
 * nothing differs, the rebuilt commits have the trees of the original ones.
 *
 * Writes to the changeset are refused as busy while it runs. A step whose
 * op fails, for a reason a user can answer, is made again without that op,
 * and the op becomes a question that offers to skip it, unless `decisions`
 * skips it already. If a question is left, or an op fails for another
 * reason, the branch is not moved, the worktree is put back on the branch,
 * and the step files of the rebuilt commits are removed.
 * @param checkout Checkout of the changeset.
 * @param options What to rebuild onto, and what to leave out.
 * @returns 'updated' with the new head; 'stopped' with the questions;
 *   'failed' with a message that holds no paths.
 * @throws ChangeSetBusyError if something else holds the changeset.
 * @throws ChangeSetUnrecordedError if the changeset has edits or commits
 *   that no step records, or does not start from `base`.
 * @throws Error if the worktree could not be put back on the branch; writes
 *   to the changeset are then refused as busy until it is recovered.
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

// The steps of the changeset, oldest first. Every commit from the base to
// the branch must have its step, and the worktree must hold no edits.
async function recordedSteps(run: Rebuild, head: string): Promise<Step[]> {
  const { checkout, binding, history, branch, options } = run;
  const current = await new GitRepository(checkout.basePath).currentBranch();
  if (current !== branch) {
    throw new Error(`The changeset is not on its branch '${branch}'`);
  }
  const dirty = await checkout.git.hasUncommittedChanges();
  const steps: Step[] = [];
  const unrecorded: string[] = [];
  if (!(await history.isAncestor(options.base, head))) {
    unrecorded.push(head);
  } else {
    // A write commits the project's files alone: a commit that changes a
    // file outside the project was not made through Cyberismo.
    const outside = new Set(
      await history.commitsOutsideProject(options.base, head),
    );
    for (const commit of await history.commits(options.base, head)) {
      const step = await binding.journal.step(commit);
      if (step && !outside.has(commit)) {
        steps.push(step);
      } else {
        unrecorded.push(commit);
      }
    }
  }
  if (dirty || unrecorded.length > 0) {
    throw new ChangeSetUnrecordedError(binding.id, {
      dirty,
      commits: unrecorded,
    });
  }
  return steps;
}

async function rebuildHeld(run: Rebuild): Promise<UpdateResult> {
  const { checkout, binding, history, branch, options } = run;
  const oldHead = await history.resolveRef(branch);
  const steps = await recordedSteps(run, oldHead);
  const round: Round = { replayed: 0, skipped: [], notices: [], questions: [] };

  binding.rebuilding = true;
  try {
    await checkout.lock.exclusive(async () => {
      await checkout.git.checkoutDetached(options.onto);
      await checkout.reload();
    });
    for (const step of steps) {
      await replayStep(run, step, round);
    }
    if (round.questions.length > 0) {
      await stopRound(run);
      return {
        status: 'stopped',
        questions: round.questions,
        progress: {
          steps: steps.length,
          ops: steps.reduce((sum, step) => sum + step.ops.length, 0),
        },
      };
    }
    try {
      await checkout.git.moveBranchHere(branch, oldHead);
    } catch (error) {
      logger().warn({ error, branch }, 'Branch moved during a rebuild');
      throw new RebuildFailure(
        'The changeset changed while it was rebuilt; try again',
      );
    }
  } catch (error) {
    try {
      await stopRound(run);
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
  await binding.journal.prune(await history.commits(options.onto, head));
  binding.rebuilding = false;
  await sealReload(run);
  return {
    status: 'updated',
    base: options.onto,
    head,
    replayed: round.replayed,
    skipped: round.skipped,
    alreadyInProject: [],
    notices: round.notices,
    problems: { validation: [], logic: [] },
  };
}

// Makes one step again, as one write. An op that fails for a reason a
// question covers is left out, and the step is made again without it.
async function replayStep(run: Rebuild, step: Step, round: Round) {
  const { checkout, history, token, options } = run;
  const drop = new Set(options.drop ?? []);
  const decisions = options.decisions ?? {};
  // A question that is answered skip leaves its ops out; one that is not
  // is asked.
  const ask = (question: StopQuestion, left: RecordedOp[]) => {
    if (decisions[question.id] === 'skip') {
      round.skipped.push(
        ...left.map((op) => ({ op: op.id, why: 'chosen' as const })),
      );
    } else {
      round.questions.push(question);
    }
  };
  let ops = step.ops.filter((op) => {
    if (drop.has(op.id)) {
      round.skipped.push({ op: op.id, why: 'reverted' });
      return false;
    }
    // A change a newer version made cannot be made again here.
    if (op.v !== 1 || step.schemaVersion > SCHEMA_VERSION) {
      ask(
        opFailureQuestion(
          step,
          op,
          'not-allowed',
          new Error('The change was made by a newer version of Cyberismo'),
        ),
        [op],
      );
      return false;
    }
    return true;
  });
  if (ops.length === 0) {
    return;
  }
  const ws = Workspace.replaying(
    checkout,
    step.actor,
    step.identity ?? (await authorOf(history, step)),
    token,
  );

  while (ops.length > 0) {
    const replays: ReplayedOp[] = ops.map((original) => ({
      original,
      fresh: [],
      unused: [],
    }));
    let failed: ReplayedOp | undefined;
    try {
      await runWithCommitContext(
        { at: new Date(step.at), timeZone: step.timeZone },
        () =>
          ws.atomic(async () => {
            for (const replay of replays) {
              failed = replay;
              await ReplayContext.run(step.id, replay, () =>
                dispatch(ws, replay.original, history),
              );
            }
            failed = undefined;
          }, step.message),
      );
    } catch (error) {
      const reason = failureReason(error);
      if (!reason) {
        logger().warn({ error, step: step.id }, 'A step failed in a rebuild');
        throw new RebuildFailure(failureMessage(checkout, error));
      }
      // A failure after the ops ran, such as a logic refusal of the
      // commit, is no one op's: the whole step is the question.
      const left: RecordedOp[] = failed ? [failed.original] : ops;
      ask(
        failed
          ? opFailureQuestion(step, failed.original, reason, error)
          : stepFailureQuestion(step, ops, error),
        left,
      );
      ops = ops.filter((op) => !left.includes(op));
      continue;
    }
    for (const { original, replayed, fresh, unused } of replays) {
      round.notices.push(
        ...replayNotices(original, replayed ?? original, {
          fresh,
          unused: unused.flatMap((entry) => entry.keys),
        }),
      );
    }
    round.replayed += ops.length;
    return;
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

// The message of a failure, without the checkout's path.
function failureMessage(checkout: Checkout, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(checkout.basePath).join('.');
}

// Puts the worktree back on the branch, which never moved, drops the step
// files of the commits the rebuild made, and re-reads the checkout.
async function stopRound(run: Rebuild) {
  const { checkout, binding, history, branch, options } = run;
  await checkout.lock.exclusive(async () => {
    await checkout.git.forceCheckout(branch);
    await checkout.reload();
  });
  await binding.journal.prune(
    await history.commits(options.base, await history.headCommit()),
  );
  binding.rebuilding = false;
  await sealReload(run);
}

// Tells the checkout's listeners to read it again: what they read while the
// rebuild ran may be gone.
async function sealReload(run: Rebuild) {
  const { checkout, token, options } = run;
  await checkout.lock.write({ actor: options.actor, pass: token }, async () => {
    checkout.lock.currentTx()!.cause = 'update';
  });
}
