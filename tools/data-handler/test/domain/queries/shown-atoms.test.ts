// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { groupShownAtoms } from '../../../src/domain/queries/shown-atoms.js';

describe('groupShownAtoms', () => {
  it('groups atoms by name and arity, reading past strings and nested terms', () => {
    const answer = groupShownAtoms([
      'p(a,"b,c(",f(x,y))\nq(1)',
      'p(b,"",g)',
      'p(c)',
    ]);

    expect(answer).toEqual({
      shown: [
        { predicate: 'p/1', count: 1, atoms: ['p(c)'] },
        {
          predicate: 'p/3',
          count: 2,
          atoms: ['p(a,"b,c(",f(x,y))', 'p(b,"",g)'],
        },
        { predicate: 'q/1', count: 1, atoms: ['q(1)'] },
      ],
      shownCount: 4,
      predicateCount: 3,
      truncated: false,
    });
  });

  it('groups classically negated atoms by their own predicate', () => {
    const { shown } = groupShownAtoms(['-p(a)\np(b)\n-p(a,b)']);

    expect(shown.map(({ predicate }) => predicate)).toEqual([
      '-p/1',
      '-p/2',
      'p/1',
    ]);
  });

  it('puts shown terms that are not atoms with arguments in one group', () => {
    const { shown } = groupShownAtoms(['decision_5\n"text"\n42\n(a,b)']);

    expect(shown).toEqual([
      {
        predicate: '(terms)',
        count: 4,
        atoms: ['"text"', '(a,b)', '42', 'decision_5'],
      },
    ]);
  });

  it('counts an atom shown in several lines once', () => {
    expect(groupShownAtoms(['p(a)', 'p(a)']).shownCount).toBe(1);
  });

  it('keeps atoms up to the limits, smallest groups first, and the counts complete', () => {
    const answers = ['a(1)', 'a(2)', 'a(3)', 'b(1)'];

    const byAtoms = groupShownAtoms(answers, {
      atoms: 2,
      chars: 1000,
      groupChars: 0,
    });
    expect(byAtoms.truncated).toBe(true);
    expect(byAtoms.shownCount).toBe(4);
    expect(byAtoms.shown).toEqual([
      { predicate: 'a/1', count: 3, atoms: ['a(1)'] },
      { predicate: 'b/1', count: 1, atoms: ['b(1)'] },
    ]);

    const byChars = groupShownAtoms(answers, {
      atoms: 100,
      chars: 15,
      groupChars: 0,
    });
    expect(byChars.truncated).toBe(true);
    expect(byChars.shown).toEqual([
      { predicate: 'a/1', count: 3, atoms: ['a(1)'] },
      { predicate: 'b/1', count: 1, atoms: ['b(1)'] },
    ]);
  });

  it('keeps no atom after the first one cut', () => {
    const { shown } = groupShownAtoms(['a("long text")', 'b(1)', 'b(2)'], {
      atoms: 100,
      chars: 8,
      groupChars: 0,
    });

    expect(shown).toEqual([
      { predicate: 'a/1', count: 1, atoms: [] },
      { predicate: 'b/1', count: 2, atoms: [] },
    ]);
  });

  it('leaves out the groups that no longer fit, and counts them', () => {
    const answer = groupShownAtoms(['a(1)', 'b(1)', 'c(1)'], {
      atoms: 100,
      chars: 34,
      groupChars: 10,
    });

    expect(answer.truncated).toBe(true);
    expect(answer.predicateCount).toBe(3);
    expect(answer.shown).toEqual([
      { predicate: 'a/1', count: 1, atoms: ['a(1)'] },
      { predicate: 'b/1', count: 1, atoms: ['b(1)'] },
    ]);
  });
});
