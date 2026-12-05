// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { TFunction } from 'i18next';
import type {
  OpSummary,
  StopQuestion,
  StopReason,
  UpdateProgress,
} from '@cyberismo/model';
import type { StopDecisions } from './api/changesets';

/**
 * The questions of a round in the order of the changeset's history: by the
 * change that each is about first.
 */
export function inLogOrder(questions: StopQuestion[]): StopQuestion[] {
  return questions
    .map((question, index) => ({ question, index }))
    .sort(
      (a, b) =>
        a.question.position.step - b.question.position.step ||
        a.index - b.index,
    )
    .map(({ question }) => question);
}

// The ops that the questions answered with skip skip with them.
function skippedWith(
  questions: StopQuestion[],
  answers: StopDecisions,
): Set<string> {
  const skipped = new Set<string>();
  for (const question of questions) {
    if (answers[question.id] !== 'skip') continue;
    for (const dependent of question.dependents) skipped.add(dependent.op);
  }
  return skipped;
}

/**
 * The question of the round to ask now: the first in log order that has
 * no answer yet. A question whose changes a skip of an earlier one already
 * skips is not asked. Undefined when the round needs no more answers.
 */
export function nextQuestion(
  questions: StopQuestion[],
  answers: StopDecisions,
): StopQuestion | undefined {
  const skipped = skippedWith(questions, answers);
  return inLogOrder(questions).find(
    (question) =>
      answers[question.id] === undefined &&
      !question.ops.every((op) => skipped.has(op.op)),
  );
}

/**
 * The answers of a round to send in one update call: those to the
 * questions of the round only.
 */
export function roundDecisions(
  questions: StopQuestion[],
  answers: StopDecisions,
): StopDecisions {
  return Object.fromEntries(
    questions
      .filter((question) => answers[question.id] !== undefined)
      .map((question) => [question.id, answers[question.id]]),
  );
}

// The reasons at which a change can be applied as it is: the project
// changed what the change is about, but the change can still be made.
const APPLY_REASONS = new Set<StopReason>([
  'transitioned',
  'changed-in-project',
]);

/**
 * Whether the stop offers "Apply my change": `offered`; `refused` when the
 * reason allows it but something refuses it now, which `refusedBy` says;
 * or `none` when the reason never allows it, such as a missing card or a
 * workflow rule.
 */
export function applyChoice(
  question: StopQuestion,
): 'offered' | 'refused' | 'none' {
  if (!APPLY_REASONS.has(question.reason)) return 'none';
  return question.canApply ? 'offered' : 'refused';
}

/** Later changes that a skip skips too, grouped by what they do. */
export interface DependentGroup {
  summary: string;
  card?: { key: string; title: string };
  count: number;
}

/**
 * The dependents of a question, grouped by the card and what is done to
 * it, in the order they were made: three edits of the content of one card
 * are one line.
 */
export function groupDependents(dependents: OpSummary[]): DependentGroup[] {
  const groups = new Map<string, DependentGroup>();
  for (const op of dependents) {
    const id = `${op.card?.key ?? ''}\u0000${op.summary}`;
    const group = groups.get(id);
    if (group) group.count += 1;
    else
      groups.set(id, {
        summary: op.summary,
        ...(op.card && { card: op.card }),
        count: 1,
      });
  }
  return [...groups.values()];
}

/** A change as one line of text: what it does, and to which card. */
export function opText(
  t: TFunction,
  op: Pick<OpSummary, 'summary' | 'card'>,
): string {
  return op.card
    ? t('changeset.update.change', {
        summary: op.summary,
        title: op.card.title || op.card.key,
      })
    : op.summary;
}

/** A stop's progress as a percentage: how far the update got. */
export function percentOf(step: number, steps: number): number {
  if (steps <= 0) return 0;
  return Math.min(100, Math.max(0, (step / steps) * 100));
}

/**
 * The change that a running update makes now, as "change N of M": one past
 * the changes it has made, and never past the last. Undefined until the
 * update knows how many changes it makes.
 */
export function currentStep(
  progress: UpdateProgress | undefined,
): { step: number; steps: number } | undefined {
  if (!progress || progress.steps <= 0) return undefined;
  return {
    step: Math.min(progress.step + 1, progress.steps),
    steps: progress.steps,
  };
}
