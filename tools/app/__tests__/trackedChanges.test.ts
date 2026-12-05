// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type {
  ActorRef,
  ChangeList,
  ContentLine,
  QueryResult,
} from '@cyberismo/model';
import {
  branchCounts,
  cardStops,
  changeStops,
  currentStop,
  parentOfPath,
  partAuthors,
  sourceChangeCounts,
  sourceRows,
  treeOrder,
  withDeletedCards,
  wordDiff,
} from '@/lib/trackedChanges';
import { ann, card, op } from './helpers/changes';

type TreeNode = QueryResult<'tree'>;

const node = (key: string, children: TreeNode[] = []): TreeNode => ({
  key,
  title: `Card ${key}`,
  rank: '',
  cardType: 'page',
  isHidden: false,
  children,
});

const list = (overrides: Partial<ChangeList>): ChangeList =>
  ({
    resources: [],
    settingsChanged: false,
    cards: [],
    ...overrides,
  }) as unknown as ChangeList;

const agent: ActorRef = {
  kind: 'user',
  id: 'ann',
  name: 'Ann Example',
  agent: { name: 'Claude Code' },
} as ActorRef;

describe('cardStops', () => {
  it('lists the changes of a card as the card shows them', () => {
    const stops = cardStops(
      card('A', {
        kind: 'moved',
        fields: [
          { name: 'base/fieldTypes/owner', before: null, after: 'ann' },
          { name: 'lastTransitioned', before: 'x', after: 'y' },
        ],
        links: {
          added: [{ linkType: 'base/linkTypes/uses', cardKey: 'B' }],
          removed: [{ linkType: 'base/linkTypes/uses', cardKey: 'C' }],
        },
        attachments: { added: ['new.png'], removed: ['old.png'], changed: [] },
      }),
    );
    expect(stops.map((stop) => stop.id)).toEqual([
      'card:A/moved',
      'card:A/field/base/fieldTypes/owner',
      'card:A/link/added/base/linkTypes/uses/B/',
      'card:A/link/removed/base/linkTypes/uses/C/',
      'card:A/attachment/new.png',
      'card:A/attachment/old.png',
      'card:A/content',
    ]);
  });

  it('makes a new and a deleted card one change each', () => {
    expect(cardStops(card('A', { kind: 'created' })).map((s) => s.id)).toEqual([
      'card:A',
    ]);
    expect(cardStops(card('A', { kind: 'deleted' })).map((s) => s.id)).toEqual([
      'card:A',
    ]);
  });

  it('keeps a card whose only changes are bookkeeping as one change', () => {
    const stops = cardStops(
      card('A', {
        contentChanged: false,
        fields: [{ name: 'lastTransitioned', before: 'x', after: 'y' }],
      }),
    );
    expect(stops.map((stop) => stop.id)).toEqual(['card:A']);
  });
});

describe('the tree with deleted cards', () => {
  it('finds the parent of a card from its folder', () => {
    expect(parentOfPath('cardRoot/A')).toBeUndefined();
    expect(parentOfPath('cardRoot/A/c/B')).toBe('A');
    expect(parentOfPath('cardRoot/A/c/B/c/C')).toBe('B');
  });

  it('puts deleted cards back under their parents, after their siblings', () => {
    const tree = [node('A', [node('B')]), node('E')];
    const changes = list({
      cards: [
        card('D', { kind: 'deleted', path: 'cardRoot/A/c/C/c/D' }),
        card('C', { kind: 'deleted', path: 'cardRoot/A/c/C' }),
        card('F', { kind: 'deleted', path: 'cardRoot/F' }),
        // A template card is not in the tree.
        card('T', { kind: 'deleted', template: 'base/templates/t' }),
      ],
    });
    const full = withDeletedCards(tree, changes);
    expect(treeOrder(full)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    // The tree given stays as it is.
    expect(treeOrder(tree)).toEqual(['A', 'B', 'E']);
  });

  it('counts the changed cards below each card', () => {
    const tree = [node('A', [node('B', [node('C')]), node('D')]), node('E')];
    const counts = branchCounts(tree, new Set(['B', 'C', 'E']));
    expect([...counts]).toEqual([
      ['B', 1],
      ['A', 2],
    ]);
  });
});

describe('changeStops', () => {
  it('goes to configuration first, then to the cards in tree order', () => {
    const tree = [node('A', [node('B')]), node('C')];
    const stops = changeStops(
      list({
        settingsChanged: true,
        resources: [
          { path: '.cards/local/calculations/x.lp', status: 'M', name: 'x' },
        ],
        cards: [
          card('C'),
          card('Z'),
          card('B', { kind: 'created' }),
          card('X', { kind: 'deleted', path: 'cardRoot/A/c/X' }),
        ],
      }),
      tree,
    );
    expect(stops.map((stop) => stop.id)).toEqual([
      'settings',
      'resource:.cards/local/calculations/x.lp',
      'card:B',
      'card:X',
      'card:C/content',
      // A card that the tree does not show comes last.
      'card:Z/content',
    ]);
  });
});

describe('currentStop', () => {
  const stops = changeStops(
    list({
      cards: [
        card('A', {
          fields: [{ name: 'title', before: 'Old', after: 'New' }],
        }),
        card('B'),
      ],
    }),
    [node('A'), node('B')],
  );

  it('is the change that the URL names, on its page', () => {
    expect(currentStop(stops, 'card:A/content', { cardKey: 'A' })).toBe(1);
  });

  it('is the first change of the card when the URL names none of it', () => {
    expect(currentStop(stops, null, { cardKey: 'A' })).toBe(0);
    expect(currentStop(stops, 'card:B/content', { cardKey: 'A' })).toBe(0);
  });

  it('is none on a page without changes', () => {
    expect(currentStop(stops, null, { cardKey: 'Q' })).toBe(-1);
  });
});

describe('partAuthors', () => {
  it('names who made the ops of the kind that changes the part', () => {
    const change = card('A', {
      ops: [
        { ...op('1'), kind: 'cards.addLink' },
        { ...op('2', agent), kind: 'cards.edit' },
        { ...op('3'), kind: 'cards.edit' },
      ],
    });
    expect(partAuthors(change, { kind: 'content' })).toEqual([agent, ann]);
    expect(
      partAuthors(change, {
        kind: 'link',
        change: 'added',
        link: { linkType: 'x', cardKey: 'B' },
      }),
    ).toEqual([ann]);
  });

  it('names every author of the card when no op is of that kind', () => {
    const change = card('A', { ops: [op('1', agent)] });
    expect(
      partAuthors(change, { kind: 'attachment', name: 'a', change: 'added' }),
    ).toEqual([agent]);
  });
});

describe('wordDiff', () => {
  it('keeps the common words and marks the rest', () => {
    expect(
      wordDiff(
        'designed for local use by a single user only.',
        'designed for local use.',
      ),
    ).toEqual([
      { kind: 'same', text: 'designed for local ' },
      { kind: 'removed', text: 'use by a single user only.' },
      { kind: 'added', text: 'use.' },
    ]);
  });

  it('joins back to the two lines', () => {
    const before = 'one two three four';
    const after = 'one 2 three four five';
    const runs = wordDiff(before, after);
    const text = (kinds: string[]) =>
      runs
        .filter((run) => kinds.includes(run.kind))
        .map((run) => run.text)
        .join('');
    expect(text(['same', 'removed'])).toBe(before);
    expect(text(['same', 'added'])).toBe(after);
  });
});

describe('sourceRows', () => {
  const line = (
    kind: ContentLine['kind'],
    text: string,
    before?: number,
    after?: number,
  ): ContentLine => ({ kind, text, before, after });

  it('pairs a removed line with the added line after it, and numbers the blocks', () => {
    const rows = sourceRows([
      line('same', 'Intro', 1, 1),
      line('removed', 'Use it alone.', 2),
      line('added', 'Use it.', undefined, 2),
      line('same', '', 3, 3),
      line('added', '== New', undefined, 4),
      line('added', 'Text', undefined, 5),
      line('removed', 'Gone', 4),
    ]);
    expect(rows.map((row) => [row.kind, row.line, row.block])).toEqual([
      ['same', 1, undefined],
      ['changed', 2, 0],
      ['same', 3, undefined],
      ['changed', 4, 1],
      ['added', 5, 1],
    ]);
    expect(rows[1].runs).toEqual([
      { kind: 'same', text: 'Use ' },
      { kind: 'removed', text: 'it alone.' },
      { kind: 'added', text: 'it.' },
    ]);
    expect(sourceChangeCounts(rows)).toEqual({ changes: 2, lines: 3 });
  });
});
