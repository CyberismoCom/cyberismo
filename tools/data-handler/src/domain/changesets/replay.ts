// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  Notice,
  RecordedOp,
  Step,
  StopQuestion,
  StopReason,
} from '@cyberismo/model';
import {
  LogicInvalidError,
  LogicNonTotalError,
} from '../../infra/logic/logic-backend.js';
import {
  ActionFailedError,
  AttachmentNotFoundError,
  CardNotFoundError,
  ContainerMismatchError,
  CycleError,
  DHValidationError,
  DuplicateCardKeyError,
  PermissionDeniedError,
  ReadOnlyContainerError,
  ResourceNotFoundError,
} from '../../shared/exceptions/index.js';

// Errors a replayed op may fail with that a user can answer by skipping
// the op: the rules, the cards or the keys are not what they were. A logic
// backend that cannot answer, or fails inside, refuses nothing: the rebuild
// fails, so that no op is skipped for it.
const REASONS: [abstract new (...args: never[]) => Error, StopReason][] = [
  [PermissionDeniedError, 'not-allowed'],
  [DHValidationError, 'not-allowed'],
  [ContainerMismatchError, 'not-allowed'],
  [CycleError, 'not-allowed'],
  [ReadOnlyContainerError, 'not-allowed'],
  [LogicInvalidError, 'not-allowed'],
  [LogicNonTotalError, 'not-allowed'],
  [CardNotFoundError, 'missing'],
  [ResourceNotFoundError, 'missing'],
  [AttachmentNotFoundError, 'missing'],
  [DuplicateCardKeyError, 'key-taken'],
];

/**
 * Why an op that a rebuild made again failed, as a question can say it.
 * An action that failed fails for what its cause is.
 * @param error What the op threw.
 * @returns the reason; undefined for a failure that no question covers,
 *   which ends the rebuild.
 */
export function failureReason(error: unknown): StopReason | undefined {
  if (error instanceof ActionFailedError) {
    return failureReason(error.cause);
  }
  return REASONS.find(([type]) => error instanceof type)?.[1];
}

// A short text of what an op does, for the user. Holds no paths.
function opSummary(op: RecordedOp): string {
  const on = op.cards.length > 0 ? ` on ${op.cards.join(', ')}` : '';
  return `${op.kind}${on}`;
}

// The op as a question lists it.
function questionOp(step: Step, op: RecordedOp): StopQuestion['ops'][number] {
  return {
    op: op.id,
    step: step.id,
    kind: op.kind,
    summary: opSummary(op),
    actor: step.actor,
    at: step.at,
  };
}

// What the user reads of a failure: the error's message, which domain
// errors write for the user.
function failureText(error: unknown): string {
  const cause = error instanceof ActionFailedError ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The question of an op that failed when it was made again. Only skipping
 * it is offered: apply is what just failed.
 * @param step The step of the op.
 * @param op The op.
 * @param reason Why it failed.
 * @param error What it threw.
 */
export function opFailureQuestion(
  step: Step,
  op: RecordedOp,
  reason: StopReason,
  error: unknown,
): StopQuestion {
  const text = failureText(error);
  return {
    id: `${reason}:op:${op.id}`,
    reason,
    ...(op.cards.length > 0 && { card: op.cards[0] }),
    ops: [questionOp(step, op)],
    dependents: [],
    project: { before: null, after: null },
    choices: ['skip'],
    refusedBy: text,
    message: `${opSummary(op)} cannot be made again: ${text}`,
  };
}

/**
 * The question of a step whose ops ran when made again, but whose result
 * the logic programs refuse. No one op is to blame, so the whole step is
 * the question, and only skipping it is offered.
 * @param step The step.
 * @param ops The ops of the step that ran.
 * @param error What the commit of the step threw.
 */
export function stepFailureQuestion(
  step: Step,
  ops: RecordedOp[],
  error: unknown,
): StopQuestion {
  const text = failureText(error);
  return {
    id: `not-allowed:step:${step.id}`,
    reason: 'not-allowed',
    ops: ops.map((op) => questionOp(step, op)),
    dependents: [],
    project: { before: null, after: null },
    choices: ['skip'],
    refusedBy: text,
    message: `The changes of "${step.message}" cannot be made again: ${text}`,
  };
}

// The items of one list and not the other, each once, sorted.
function difference(a: string[], b: string[]): string[] {
  const inA = new Set(a);
  const inB = new Set(b);
  return [
    ...new Set([
      ...a.filter((item) => !inB.has(item)),
      ...b.filter((item) => !inA.has(item)),
    ]),
  ].sort();
}

/**
 * What an op did differently when it was made again: its hooks or cascades
 * changed other cards, or its key tape did not fit the templates.
 * @param original The op as recorded before.
 * @param replayed The op as the replay recorded it.
 * @param keys The keys the replay made new, and the recorded keys it did
 *   not use.
 */
export function replayNotices(
  original: RecordedOp,
  replayed: RecordedOp,
  keys: { fresh: string[]; unused: string[] },
): Notice[] {
  const notices: Notice[] = [];
  const diverged = [
    ...difference(original.observed.updated, replayed.observed.updated),
    ...difference(original.observed.removed, replayed.observed.removed),
  ];
  if (diverged.length > 0) {
    notices.push({
      kind: 'hooks-diverged',
      opId: original.id,
      cards: [...new Set(diverged)].sort(),
    });
  }
  if (keys.fresh.length > 0) {
    notices.push({ kind: 'fresh-key', opId: original.id, cards: keys.fresh });
  }
  if (keys.unused.length > 0) {
    notices.push({ kind: 'unused-key', opId: original.id, cards: keys.unused });
  }
  return notices;
}
