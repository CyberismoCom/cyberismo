// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { ChangeList, MergeCheck } from '@cyberismo/model';
import {
  busyWith,
  detailLines,
  logicProgramOf,
  mergeCause,
  notReviewedCount,
  problemTarget,
} from '@/lib/mergeCheck';
import { card } from './helpers/changes';

const check = (refusals: MergeCheck['refusals']): MergeCheck => ({
  head: 'h',
  projectHead: 'p',
  canMerge: refusals.length === 0,
  refusals,
  contentChecked: true,
  warnings: [],
});

describe('mergeCause', () => {
  it('is the first refusal, which a merge meets first', () => {
    const cause = mergeCause(
      check([
        { code: 'changeset-behind', message: 'behind', details: {} },
        { code: 'changeset-invalid', message: 'invalid', details: {} },
      ]),
    );
    expect(cause?.code).toBe('changeset-behind');
  });

  it('is undefined when nothing refuses the merge, or before the check', () => {
    expect(mergeCause(check([]))).toBeUndefined();
    expect(mergeCause(undefined)).toBeUndefined();
  });
});

describe('detailLines', () => {
  it('reads the strings of a list in the details, and nothing else', () => {
    const cause = {
      code: 'changeset-invalid' as const,
      message: 'm',
      details: { errors: ['one', 2, 'two'], files: 'not a list' },
    };
    expect(detailLines(cause, 'errors')).toEqual(['one', 'two']);
    expect(detailLines(cause, 'files')).toEqual([]);
  });
});

describe('busyWith', () => {
  it('tells what holds a busy changeset', () => {
    const busy = (doing: unknown) => ({
      code: 'changeset-busy' as const,
      message: 'busy',
      details: { doing },
    });
    expect(busyWith(busy('merge'))).toBe('merge');
    expect(busyWith(busy('discard'))).toBe('discard');
    // An unknown activity is taken as an update.
    expect(busyWith(busy('other'))).toBe('update');
    expect(
      busyWith({ code: 'changeset-behind', message: 'm', details: {} }),
    ).toBeUndefined();
  });
});

describe('problemTarget', () => {
  it('finds the card that a validation error names', () => {
    expect(problemTarget("Card 'tst_abc1' has invalid state 'Gone'")).toEqual({
      kind: 'card',
      key: 'tst_abc1',
    });
  });

  it('finds the resource that a validation error names', () => {
    expect(
      problemTarget("Resource 'tst/workflows/simple' has no initial state"),
    ).toEqual({ kind: 'resource', name: 'tst/workflows/simple' });
    expect(
      problemTarget('Invalid calculation tst/calculations/count.'),
    ).toEqual({ kind: 'resource', name: 'tst/calculations/count' });
  });

  it('finds nothing in an error that names neither', () => {
    expect(problemTarget('Something is wrong')).toBeUndefined();
  });
});

describe('logicProgramOf', () => {
  const changes = { cards: [card('tst_abc1')] } as unknown as ChangeList;

  it('is the resource whose program the logic engine names', () => {
    expect(
      logicProgramOf(
        "Parsing failed when processing program 'tst/calculations/count' with errors: x",
        'tst',
      ),
    ).toBe('tst/calculations/count');
  });

  it('is the program of a card, under the project prefix', () => {
    expect(
      logicProgramOf(
        "Parsing failed when processing program 'tst_abc1' with errors: x",
        'tst',
        changes,
      ),
    ).toBe('tst/cards/tst_abc1');
  });

  it('is a resource that the error names elsewhere', () => {
    expect(logicProgramOf('Failed in tst/calculations/count: x', 'tst')).toBe(
      'tst/calculations/count',
    );
  });

  it('is undefined when the error names no program of the project', () => {
    expect(
      logicProgramOf(
        "Parsing failed when processing program 'main program' with errors: x",
        'tst',
      ),
    ).toBeUndefined();
    expect(logicProgramOf('No total answer', 'tst')).toBeUndefined();
  });
});

describe('notReviewedCount', () => {
  it('counts the cards that are not reviewed as they are now', () => {
    const changes = {
      counts: { cards: 5, reviewed: 2 },
    } as unknown as ChangeList;
    expect(notReviewedCount(changes)).toBe(3);
    expect(notReviewedCount(undefined)).toBe(0);
  });
});
