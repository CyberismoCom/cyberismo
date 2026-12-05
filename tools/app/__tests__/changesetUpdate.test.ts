// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  applyChoice,
  currentStep,
  groupDependents,
  inLogOrder,
  nextQuestion,
  percentOf,
  roundDecisions,
} from '@/lib/changesetUpdate';
import reducer, {
  initialState,
  questionAnswered,
  reportDismissed,
  reportShown,
  updateClosed,
  updateCompleted,
  updateHidden,
  updateRunning,
  updateStopped,
  type UpdateReport,
} from '@/lib/slices/changesetUpdate';
import { op, question } from './helpers/changes';

describe('the decisions of a round', () => {
  it('asks the questions one at a time in log order', () => {
    const late = question('late', { position: { step: 7, steps: 10 } });
    const early = question('early', { position: { step: 2, steps: 10 } });
    const questions = [late, early];
    expect(inLogOrder(questions).map((each) => each.id)).toEqual([
      'early',
      'late',
    ]);
    expect(nextQuestion(questions, {})?.id).toBe('early');
    expect(nextQuestion(questions, { early: 'apply' })?.id).toBe('late');
    expect(
      nextQuestion(questions, { early: 'apply', late: 'skip' }),
    ).toBeUndefined();
  });

  it('does not ask about changes that a skip already skips', () => {
    const parent = question('missing:card:A', {
      reason: 'missing',
      choices: ['skip'],
      canApply: false,
      dependents: [op('child-1'), op('child-2')],
      position: { step: 3, steps: 10 },
    });
    const child = question('transitioned:card:B', {
      ops: [op('child-1'), op('child-2')],
      position: { step: 5, steps: 10 },
    });
    const other = question('transitioned:card:C', {
      ops: [op('other')],
      position: { step: 6, steps: 10 },
    });
    const questions = [parent, child, other];

    expect(nextQuestion(questions, {})?.id).toBe(parent.id);
    // After the skip, the dependent change is not asked about.
    const answers = { [parent.id]: 'skip' as const };
    expect(nextQuestion(questions, answers)?.id).toBe(other.id);
    // The round sends the answers given, and none for what was not asked.
    expect(
      roundDecisions(questions, { ...answers, [other.id]: 'apply' }),
    ).toEqual({ [parent.id]: 'skip', [other.id]: 'apply' });
  });

  it('sends only the answers of the round', () => {
    const one = question('one');
    expect(roundDecisions([one], { one: 'skip', stale: 'apply' })).toEqual({
      one: 'skip',
    });
  });

  it('offers apply only where the reason allows it', () => {
    expect(applyChoice(question('a'))).toBe('offered');
    expect(applyChoice(question('b', { reason: 'changed-in-project' }))).toBe(
      'offered',
    );
    // Something refuses it now.
    expect(
      applyChoice(
        question('a2', {
          canApply: false,
          choices: ['skip'],
          refusedBy: 'Not valid',
        }),
      ),
    ).toBe('refused');
    // A missing card, a workflow rule and a taken key never offer it,
    // whatever the backend says.
    for (const reason of ['missing', 'not-allowed', 'key-taken'] as const) {
      expect(
        applyChoice(question(reason, { reason, choices: ['apply', 'skip'] })),
      ).toBe('none');
    }
  });

  it('groups the dependents by card and what is done to it', () => {
    const card = { key: 'A', title: 'Aggregates' };
    const edit = (id: string) => ({
      ...op(id),
      summary: 'Edit content',
      card,
    });
    expect(
      groupDependents([
        edit('1'),
        { ...op('2'), summary: 'Add link', card },
        edit('3'),
        edit('4'),
      ]),
    ).toEqual([
      { summary: 'Edit content', card, count: 3 },
      { summary: 'Add link', card, count: 1 },
    ]);
  });

  it('says how far the update got', () => {
    expect(percentOf(34, 120)).toBeCloseTo(28.33, 1);
    expect(percentOf(0, 0)).toBe(0);
    expect(percentOf(12, 10)).toBe(100);
  });

  it('names the change that a running update makes now', () => {
    expect(currentStep({ step: 33, steps: 120 })).toEqual({
      step: 34,
      steps: 120,
    });
    // The last change, and the moment after it.
    expect(currentStep({ step: 120, steps: 120 })).toEqual({
      step: 120,
      steps: 120,
    });
    // Before the update knows how many changes it makes.
    expect(currentStep({ step: 0, steps: 0 })).toBeUndefined();
    expect(currentStep(undefined)).toBeUndefined();
  });
});

describe('the update slice', () => {
  const scope = { projectPrefix: 'TST', changeSetId: 'cs000001' };
  const report = {
    status: 'updated',
    base: 'b',
    head: 'h',
    replayed: 3,
    skipped: [],
    alreadyInProject: [],
    notices: [],
    counts: {
      replayed: 3,
      asRecorded: 3,
      alreadyInProject: 0,
      applied: 0,
      skipped: 0,
    },
    problems: { validation: [], logic: [] },
    policyChecks: [],
  } satisfies UpdateReport;

  it('follows an update from its start to its report', () => {
    let state = reducer(initialState, updateRunning(scope));
    expect(state.session?.phase).toBe('running');
    state = reducer(state, updateHidden());
    expect(state.session?.hidden).toBe(true);

    state = reducer(state, updateStopped([question('q1'), question('q2')]));
    // A stop shows the dialog again.
    expect(state.session).toMatchObject({ phase: 'stopped', hidden: false });
    state = reducer(state, questionAnswered({ id: 'q1', choice: 'skip' }));
    expect(state.session?.answers).toEqual({ q1: 'skip' });

    // The update goes on with the answers: a new round starts clean.
    state = reducer(state, updateRunning(scope));
    expect(state.session).toMatchObject({
      phase: 'running',
      questions: [],
      answers: {},
    });

    state = reducer(
      state,
      updateCompleted({ report, at: '2026-12-04T10:42:00.000Z' }),
    );
    expect(state.session?.phase).toBe('report');
    expect(state.reports['TST/cs000001'].report).toBe(report);

    // The report stays one click away after the dialog closes.
    state = reducer(state, updateClosed());
    expect(state.session).toBeNull();
    state = reducer(state, reportShown(scope));
    expect(state.session?.phase).toBe('report');
    state = reducer(state, updateClosed());
    state = reducer(state, reportDismissed(scope));
    expect(state.reports).toEqual({});
  });
});
