// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  CardChange,
  ChangeList,
  ContentLine,
  OpSummary,
} from '@cyberismo/model';
import {
  REVIEW_FILTERS,
  authorsOf,
  byAuthor,
  fieldValueText,
  filterCount,
  foldUnchanged,
  historyEntries,
  inFilter,
  lineCounts,
  matchesSearch,
  moveSelection,
  nextToReview,
  reviewSections,
} from '@/lib/changeReview';

const ann: ActorRef = { kind: 'user', id: 'ann', name: 'Ann Example' };
const agent: ActorRef = { ...ann, agent: { name: 'Claude Code' } };
const bob: ActorRef = { kind: 'user', id: 'bob', name: 'Bob Example' };

const op = (id: string, actor: ActorRef = ann): OpSummary => ({
  op: id,
  step: `s-${id}`,
  commit: 'c',
  kind: 'cards.edit',
  summary: `Change ${id}`,
  actor,
  at: '2026-12-03T14:02:00.000Z',
});

function card(key: string, overrides: Partial<CardChange> = {}): CardChange {
  return {
    key,
    kind: 'modified',
    title: `Card ${key}`,
    path: `cardRoot/${key}`,
    fields: [],
    contentChanged: true,
    reordered: false,
    links: { added: [], removed: [] },
    attachments: { added: [], removed: [], changed: [] },
    ops: [op(`${key}-1`)],
    fingerprint: `f-${key}`,
    reviewed: false,
    review: 'not-reviewed',
    stateChangedInProject: false,
    notices: [],
    ...overrides,
  };
}

const cards = [
  card('a', { review: 'reviewed', reviewed: true }),
  card('b', { ops: [op('b-1', agent)] }),
  card('c', { review: 'changed-after-review', stateChangedInProject: true }),
  card('d', { ops: [op('d-1', bob)] }),
];

// Counts as the backend gives them for the cards above.
const list: ChangeList = {
  base: 'base',
  head: 'head',
  behind: false,
  updating: false,
  resources: [
    {
      path: '.cards/local/calculations/x/calculation.lp',
      status: 'M',
      name: 'bat/calculations/x',
    },
  ],
  settingsChanged: true,
  cards,
  steps: 4,
  reviewed: 1,
  counts: {
    cards: 4,
    created: 0,
    modified: 4,
    moved: 0,
    deleted: 0,
    reviewed: 1,
    changedAfterReview: 1,
    notReviewed: 2,
    stateChangedInProject: 1,
    configuration: 2,
  },
  notices: [],
};

const sections = reviewSections(list);
const items = [...sections.configuration, ...sections.cards];

describe('the rows of the change list', () => {
  it('puts the configuration first: the settings, then resources by path', () => {
    expect(sections.configuration.map((item) => item.id)).toEqual([
      'settings',
      'resource:.cards/local/calculations/x/calculation.lp',
    ]);
    expect(sections.cards.map((item) => item.id)).toEqual([
      'card:a',
      'card:b',
      'card:c',
      'card:d',
    ]);
  });
});

describe('counts and filters', () => {
  it('shows as many rows in each filter as the backend counts', () => {
    for (const filter of REVIEW_FILTERS) {
      expect(
        items.filter((item) => inFilter(item, filter)).length,
        filter,
      ).toBe(filterCount(list.counts, filter));
    }
  });

  it('takes the counts from the change list, not from its rows', () => {
    const counts = { ...list.counts, notReviewed: 270, changedAfterReview: 4 };
    expect(filterCount(counts, 'toReview')).toBe(274);
    expect(filterCount(counts, 'all')).toBe(counts.cards + 2);
  });

  it('shows configuration in all changes only, since it has no mark', () => {
    const [settings] = sections.configuration;
    expect(inFilter(settings, 'all')).toBe(true);
    expect(inFilter(settings, 'toReview')).toBe(false);
  });

  it('finds the authors of changes, an agent apart from its person', () => {
    expect(
      authorsOf(list).map((actor) => actor.agent?.name ?? actor.id),
    ).toEqual(['ann', 'Claude Code', 'bob']);
    const agentKey = 'ann/agent/Claude Code';
    expect(
      items.filter((item) => byAuthor(item, agentKey)).map((item) => item.id),
    ).toEqual(['card:b']);
    expect(items.filter((item) => byAuthor(item, null))).toHaveLength(6);
  });

  it('searches titles, keys and resource names', () => {
    const found = (query: string) =>
      items
        .filter((item) => matchesSearch(item, query, 'Project settings'))
        .map((item) => item.id);
    expect(found('card C')).toEqual(['card:c']);
    expect(found('calculations/x')).toEqual([
      'resource:.cards/local/calculations/x/calculation.lp',
    ]);
    expect(found('settings')).toEqual(['settings']);
    expect(found('  ')).toHaveLength(6);
  });
});

describe('the keys of the change list', () => {
  const ids = items.map((item) => item.id);

  it('moves up and down and stops at the ends', () => {
    expect(moveSelection(ids, 'card:a', 'ArrowDown')).toBe('card:b');
    expect(moveSelection(ids, 'card:a', 'ArrowUp')).toBe(ids[1]);
    expect(moveSelection(ids, 'card:d', 'ArrowDown')).toBe('card:d');
    expect(moveSelection(ids, 'settings', 'ArrowUp')).toBe('settings');
  });

  it('goes to the ends with Home and End', () => {
    expect(moveSelection(ids, 'card:b', 'Home')).toBe('settings');
    expect(moveSelection(ids, 'card:b', 'End')).toBe('card:d');
  });

  it('starts at the first row when none is selected', () => {
    expect(moveSelection(ids, undefined, 'ArrowDown')).toBe('settings');
    expect(moveSelection([], 'card:a', 'End')).toBeUndefined();
  });

  it('goes to the next card not reviewed, from the top after the last', () => {
    expect(nextToReview(items, 'card:a')).toBe('card:b');
    expect(nextToReview(items, 'card:b')).toBe('card:c');
    // A card changed after review is not reviewed as it is now.
    expect(nextToReview(items, 'card:d')).toBe('card:b');
    expect(nextToReview(items, undefined)).toBe('card:b');
    const allReviewed = reviewSections({
      ...list,
      cards: [card('a', { review: 'reviewed' })],
    });
    expect(
      nextToReview(
        [...allReviewed.configuration, ...allReviewed.cards],
        'card:a',
      ),
    ).toBeUndefined();
  });
});

describe('a content diff', () => {
  const same = (n: number): ContentLine => ({
    kind: 'same',
    text: `line ${n}`,
    before: n,
    after: n,
  });
  const lines: ContentLine[] = [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(same),
    { kind: 'removed', text: 'old', before: 9 },
    { kind: 'added', text: 'new', after: 9 },
    { kind: 'added', text: 'newer', after: 10 },
    ...[10, 11].map(same),
  ];

  it('counts the lines added and removed', () => {
    expect(lineCounts(lines)).toEqual({ added: 2, removed: 1 });
  });

  it('folds unchanged lines far from a change', () => {
    const rows = foldUnchanged(lines, 3);
    expect(rows[0]).toEqual({
      type: 'folded',
      start: 0,
      lines: lines.slice(0, 5),
    });
    expect(
      rows.slice(1).map((row) => (row.type === 'line' ? row.line.text : '')),
    ).toEqual([
      'line 6',
      'line 7',
      'line 8',
      'old',
      'new',
      'newer',
      'line 10',
      'line 11',
    ]);
  });

  it('keeps a single unchanged line rather than fold it', () => {
    const rows = foldUnchanged([same(1), ...lines.slice(7)], 6);
    expect(rows.every((row) => row.type === 'line')).toBe(true);
  });
});

describe('field values', () => {
  it('says empty for nothing and joins lists', () => {
    expect(fieldValueText(null)).toBeNull();
    expect(fieldValueText('')).toBeNull();
    expect(fieldValueText([])).toBeNull();
    expect(fieldValueText(['a', 'b'])).toBe('a, b');
    expect(fieldValueText(false)).toBe('false');
    expect(fieldValueText({ a: 1 })).toBe('{"a":1}');
  });
});

describe('the history of a card', () => {
  it('puts a mark that a change made lapse under that change', () => {
    const rows = historyEntries([
      { kind: 'op', op: op('1') },
      { kind: 'reviewed', at: '2026-12-04T09:05:00.000Z', by: ann },
      { kind: 'op', op: op('2', agent) },
      {
        kind: 'review-lapsed',
        at: '2026-12-04T09:40:00.000Z',
        cause: 'change',
        op: '2',
      },
      {
        kind: 'review-lapsed',
        at: '2026-12-04T10:00:00.000Z',
        cause: 'update',
      },
    ]);
    expect(rows.map((row) => row.kind)).toEqual([
      'op',
      'reviewed',
      'op',
      'review-lapsed',
    ]);
    expect(rows[2]).toMatchObject({ kind: 'op', lapsed: true });
    expect(rows[0]).toMatchObject({ kind: 'op', lapsed: false });
  });
});
