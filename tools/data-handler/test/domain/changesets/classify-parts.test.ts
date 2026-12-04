// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import type { RecordedOp, Step } from '@cyberismo/model';
import { cardFileOf } from '../../../src/domain/changesets/card-paths.js';
import { overlappingChanges } from '../../../src/domain/changesets/content-overlap.js';
import { closure } from '../../../src/domain/changesets/dependencies.js';
import { describeOp } from '../../../src/domain/changesets/describe.js';
import { newPolicyFailures } from '../../../src/domain/changesets/gates.js';
import { planRevert } from '../../../src/domain/changesets/revert-plan.js';

// An op with the given slots; nothing else of it matters here.
function op(id: string, fields: Partial<RecordedOp> = {}): RecordedOp {
  return {
    v: 1,
    id,
    kind: 'cards.edit',
    args: [],
    cards: [],
    reads: [],
    writes: [],
    creates: [],
    keyTape: [],
    observed: { updated: [], removed: [] },
    ...fields,
  };
}

describe('cardFileOf', () => {
  it.each([
    [
      'cardRoot/p_1/index.json',
      { key: 'p_1', folder: 'cardRoot/p_1', file: 'index.json' },
    ],
    [
      'cardRoot/p_1/c/p_2/index.adoc',
      {
        key: 'p_2',
        parent: 'p_1',
        folder: 'cardRoot/p_1/c/p_2',
        file: 'index.adoc',
      },
    ],
    [
      'cardRoot/p_1/a/c',
      { key: 'p_1', file: 'c', attachment: true, container: 'project' },
    ],
    [
      '.cards/local/templates/page/c/p_3/index.json',
      { key: 'p_3', container: '.cards/local/templates/page' },
    ],
    [
      '.cards/modules/mod/templates/mt/c/m_1/c/m_2/a/x.png',
      {
        key: 'm_2',
        parent: 'm_1',
        container: '.cards/modules/mod/templates/mt',
        file: 'x.png',
        attachment: true,
      },
    ],
  ])('reads %s', (path, expected) => {
    expect(cardFileOf(path)).toMatchObject(expected);
  });

  it.each([
    '.cards/local/cardsConfig.json',
    '.cards/local/templates/page.json',
    'cardRoot/p_1',
  ])('knows %s is no file of a card', (path) => {
    expect(cardFileOf(path)).toBeUndefined();
  });
});

describe('closure', () => {
  it('skips what builds on a skipped op, and what builds on that', () => {
    const create = op('create', {
      kind: 'cards.create',
      creates: ['K'],
      writes: ['card:K:exists'],
    });
    const edit = op('edit', { cards: ['K'], reads: ['card:K:exists'] });
    const other = op('other', { cards: ['L'], reads: ['card:L:exists'] });
    const move = op('move', {
      cards: ['M'],
      args: ['M', 'K'],
      writes: ['card:M:parent'],
    });
    const rank = op('rank', { cards: ['M'], reads: ['card:M:parent'] });

    expect(
      closure([create, edit, other, move, rank], ['create']).map(
        (each) => each.id,
      ),
    ).toEqual(['edit', 'move', 'rank']);
  });

  it('keeps an edit of the same card that does not build on the skipped one', () => {
    const content = op('content', {
      cards: ['K'],
      reads: ['card:K:exists', 'card:K:state', 'card:K:content'],
      writes: ['card:K:content'],
      observed: { updated: ['K'], removed: [] },
    });
    const field = op('field', {
      cards: ['K'],
      reads: ['card:K:exists', 'card:K:state', 'card:K:field:f'],
      writes: ['card:K:field:f'],
    });
    const again = op('again', {
      cards: ['K'],
      reads: ['card:K:exists', 'card:K:state', 'card:K:content'],
      writes: ['card:K:content'],
    });

    expect(
      closure([content, field, again], ['content']).map((each) => each.id),
    ).toEqual(['again']);
  });

  it('takes away the state of the cards that hooks changed', () => {
    const transition = op('transition', {
      kind: 'cards.transition',
      cards: ['A'],
      writes: ['card:A:state'],
      observed: { updated: ['A', 'B'], removed: ['C'] },
    });
    const onB = op('onB', { cards: ['B'], reads: ['card:B:state'] });
    const onC = op('onC', { cards: ['C'], reads: ['card:C:exists'] });

    expect(
      closure([transition, onB, onC], ['transition']).map((each) => each.id),
    ).toEqual(['onB', 'onC']);
  });

  it('leaves the target of a link as it was', () => {
    const link = op('link', {
      kind: 'cards.addLink',
      cards: ['A'],
      writes: ['link:A|relates|B|'],
      observed: { updated: ['A', 'B'], removed: [] },
    });
    const onB = op('onB', { cards: ['B'], reads: ['card:B:state'] });

    expect(closure([link, onB], ['link'])).toEqual([]);
  });
});

describe('planRevert', () => {
  // A step of one op.
  const stepOf = (each: RecordedOp): Step => ({
    v: 1,
    id: `step-${each.id}`,
    commit: `commit-${each.id}`,
    parent: 'parent',
    actor: { kind: 'user', id: 'ann', name: 'Ann' },
    at: '2026-01-01T00:00:00.000Z',
    timeZone: 'UTC',
    message: 'Write',
    schemaVersion: 1,
    ops: [each],
  });

  it('undoes the siblings a rank moved, not the target of a link', () => {
    const rank = op('rank', {
      kind: 'cards.rankFirst',
      cards: ['K'],
      writes: ['card:K:rank'],
      observed: { updated: ['K', 'S'], removed: [] },
    });
    const link = op('link', {
      kind: 'cards.addLink',
      cards: ['K'],
      writes: ['link:K|relates|T|'],
      observed: { updated: ['K', 'T'], removed: [] },
    });

    const planned = planRevert(
      [rank, link].map(stepOf),
      'head',
      'K',
      undefined,
      new Set(['K', 'S', 'T']),
    );

    expect(planned).toMatchObject({
      drop: ['rank', 'link'],
      plan: { collateral: ['S'], dependents: [] },
    });
  });
});

describe('overlappingChanges', () => {
  const base = 'a\nb\nc\nd\ne\n';

  it('gives the lines of each side where both changed the text', () => {
    expect(
      overlappingChanges(
        { base, mine: 'a\nB\nc\nd\ne\nf\n', project: 'z\na\nbee\nc\nd\ne\n' },
        {
          mine: [
            { from: { start: 2, count: 1 }, to: { start: 2, count: 1 } },
            { from: { start: 5, count: 0 }, to: { start: 6, count: 1 } },
          ],
          project: [
            { from: { start: 0, count: 0 }, to: { start: 1, count: 1 } },
            { from: { start: 2, count: 1 }, to: { start: 3, count: 1 } },
          ],
        },
      ),
    ).toEqual([{ base: ['b'], mine: ['B'], project: ['bee'] }]);
  });

  it('leaves out the parts only one side changed', () => {
    expect(
      overlappingChanges(
        { base, mine: 'A\nb\nc\nd\ne\n', project: 'a\nb\nc\nd\nE\n' },
        {
          mine: [{ from: { start: 1, count: 1 }, to: { start: 1, count: 1 } }],
          project: [
            { from: { start: 5, count: 1 }, to: { start: 5, count: 1 } },
          ],
        },
      ),
    ).toEqual([]);
  });
});

describe('describeOp', () => {
  it.each([
    [
      { kind: 'cards.editField', args: ['K', 'p/fieldTypes/owner', 'Ann'] },
      'Set owner to Ann',
    ],
    [
      {
        kind: 'cards.editField',
        args: ['K', 'p/fieldTypes/owner', { $unset: true }],
      },
      'Clear owner',
    ],
    [
      { kind: 'cards.transition', args: ['K', 'Content ready'] },
      'Transition Content ready',
    ],
    [{ kind: 'cards.addLabel', args: ['K', 'x'] }, 'Add label x'],
  ] as const)('says what %j does', (fields, text) => {
    expect(describeOp(op('op', fields as unknown as Partial<RecordedOp>))).toBe(
      text,
    );
  });
});

describe('newPolicyFailures', () => {
  const failure = (card: string, title: string) => ({
    card,
    category: 'Readiness',
    title,
  });

  it.each([
    ['one that failed before', [failure('A', 'Open')], []],
    ['one of another card', [failure('B', 'Open')], [failure('A', 'Open')]],
    ['one with another title', [failure('A', 'Late')], [failure('A', 'Open')]],
  ])(
    'leaves out only the failures that failed before: %s',
    (_, before, added) => {
      expect(newPolicyFailures(before, [failure('A', 'Open')])).toEqual(added);
    },
  );
});
