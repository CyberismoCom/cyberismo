// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the project view shows of a changeset when it highlights changes:
 * the changes one at a time in the order that "Next change" visits them,
 * the deleted cards in the tree, the counts of changed cards in a branch,
 * and the lines of a card's source with the words that changed. Pure
 * helpers; the components are in `components/changeset/tracked/`.
 */

import type {
  ActorRef,
  CardChange,
  ChangeList,
  ContentLine,
  JsonValue,
  LinkRef,
  OpKind,
  QueryResult,
  ResourceChange,
} from '@cyberismo/model';
import { actorKey, reviewedFields } from './changeReview';

type TreeNode = QueryResult<'tree'>;

/** What one change of a card is about. */
export type StopPart =
  /** The whole card: it is new, deleted, or changed in no other way shown. */
  | { kind: 'card' }
  /** The card moved to another parent or to another place among its siblings. */
  | { kind: 'moved' }
  | { kind: 'field'; name: string; before: JsonValue; after: JsonValue }
  | { kind: 'link'; link: LinkRef; change: 'added' | 'removed' }
  | {
      kind: 'attachment';
      name: string;
      change: 'added' | 'removed' | 'changed';
    }
  | { kind: 'content' };

/** One change that "Next change" stops at. */
export type ChangeStop =
  | { id: string; type: 'settings' }
  | { id: string; type: 'resource'; change: ResourceChange }
  | { id: string; type: 'card'; card: CardChange; part: StopPart };

/** The id of a stop, as the URL names it. */
export function stopId(cardKey: string, part: StopPart): string {
  const card = `card:${cardKey}`;
  switch (part.kind) {
    case 'card':
      return card;
    case 'moved':
    case 'content':
      return `${card}/${part.kind}`;
    case 'field':
      return `${card}/field/${part.name}`;
    case 'link':
      return `${card}/link/${part.change}/${part.link.linkType}/${part.link.cardKey}/${part.link.linkDescription ?? ''}`;
    case 'attachment':
      return `${card}/attachment/${part.name}`;
  }
}

/**
 * The changes of one card, in the order the card shows them: a new or a
 * deleted card is one change; otherwise its move, each field, each link,
 * each attachment and its content.
 */
export function cardStops(card: CardChange): ChangeStop[] {
  const stop = (part: StopPart): ChangeStop => ({
    id: stopId(card.key, part),
    type: 'card',
    card,
    part,
  });
  if (card.kind === 'created' || card.kind === 'deleted') {
    return [stop({ kind: 'card' })];
  }
  const parts: StopPart[] = [
    ...(card.kind === 'moved' || card.reordered
      ? [{ kind: 'moved' } as const]
      : []),
    ...reviewedFields(card.fields).map((field): StopPart => ({
      kind: 'field',
      ...field,
    })),
    ...card.links.added.map((link): StopPart => ({
      kind: 'link',
      link,
      change: 'added',
    })),
    ...card.links.removed.map((link): StopPart => ({
      kind: 'link',
      link,
      change: 'removed',
    })),
    ...card.attachments.added.map((name): StopPart => ({
      kind: 'attachment',
      name,
      change: 'added',
    })),
    ...card.attachments.changed.map((name): StopPart => ({
      kind: 'attachment',
      name,
      change: 'changed',
    })),
    ...card.attachments.removed.map((name): StopPart => ({
      kind: 'attachment',
      name,
      change: 'removed',
    })),
    ...(card.contentChanged ? [{ kind: 'content' } as const] : []),
  ];
  // A card whose only changes are bookkeeping is still a change to see.
  return (parts.length > 0 ? parts : [{ kind: 'card' } as const]).map(stop);
}

/**
 * The key of the parent of a card from the path of its folder, such as
 * `cardRoot/A/c/B` for the card B under A; undefined at the top level.
 */
export function parentOfPath(path: string): string | undefined {
  const segments = path.split('/');
  return segments.length >= 4 && segments[segments.length - 2] === 'c'
    ? segments[segments.length - 3]
    : undefined;
}

/**
 * The tree with the cards that the changeset deletes put back under their
 * parents, after their siblings, so that the user sees and opens them. A
 * deleted card under a deleted card goes under it.
 */
export function withDeletedCards(
  tree: TreeNode[],
  changes: ChangeList,
): TreeNode[] {
  const deleted = changes.cards
    .filter((card) => card.kind === 'deleted' && !card.template)
    // Parents first, so that a deleted child finds its deleted parent.
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  if (deleted.length === 0) return tree;
  const copy = (node: TreeNode): TreeNode => ({
    ...node,
    ...(node.children && { children: node.children.map(copy) }),
  });
  const roots = tree.map(copy);
  const byKey = new Map<string, TreeNode>();
  const index = (node: TreeNode) => {
    byKey.set(node.key, node);
    node.children?.forEach(index);
  };
  roots.forEach(index);
  for (const card of deleted) {
    if (byKey.has(card.key)) continue;
    const node: TreeNode = {
      key: card.key,
      title: card.title,
      rank: '',
      cardType: '',
      isHidden: false,
      children: [],
    };
    const parentKey = parentOfPath(card.path);
    const parent = parentKey !== undefined ? byKey.get(parentKey) : undefined;
    if (parent) {
      parent.children = [...(parent.children ?? []), node];
    } else {
      roots.push(node);
    }
    byKey.set(card.key, node);
  }
  return roots;
}

/** The keys of a tree, depth first, as the tree lists them. */
export function treeOrder(tree: TreeNode[]): string[] {
  const keys: string[] = [];
  const visit = (node: TreeNode) => {
    keys.push(node.key);
    node.children?.forEach(visit);
  };
  tree.forEach(visit);
  return keys;
}

/**
 * Every change of a changeset in the order that "Next change" visits
 * them: configuration first, then the cards in tree order, deleted cards
 * where the tree shows them, and the cards the tree does not show last.
 */
export function changeStops(
  changes: ChangeList,
  tree: TreeNode[] | undefined,
): ChangeStop[] {
  const order = new Map(
    treeOrder(tree ? withDeletedCards(tree, changes) : []).map((key, index) => [
      key,
      index,
    ]),
  );
  const place = (card: CardChange) => order.get(card.key) ?? order.size;
  const cards = changes.cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => place(a.card) - place(b.card) || a.index - b.index)
    .map(({ card }) => card);
  return [
    ...(changes.settingsChanged
      ? [{ id: 'settings', type: 'settings' } as const]
      : []),
    ...changes.resources.map((change): ChangeStop => ({
      id: `resource:${change.path}`,
      type: 'resource',
      change,
    })),
    ...cards.flatMap(cardStops),
  ];
}

/**
 * For each card of the tree, how many cards below it the changeset
 * changes; cards without changed cards below them are left out.
 */
export function branchCounts(
  tree: TreeNode[],
  changed: ReadonlySet<string>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (node: TreeNode): number => {
    let below = 0;
    for (const child of node.children ?? []) {
      below += visit(child) + (changed.has(child.key) ? 1 : 0);
    }
    if (below > 0) counts.set(node.key, below);
    return below;
  };
  tree.forEach(visit);
  return counts;
}

/**
 * The stop that the user is at: the one the URL names, if the page shows
 * it; else the first change of the page's card or resource.
 */
export function currentStop(
  stops: readonly ChangeStop[],
  asked: string | null,
  page: { cardKey?: string; resource?: string; settings?: boolean },
): number {
  const onPage = (stop: ChangeStop) =>
    stop.type === 'card'
      ? stop.card.key === page.cardKey
      : stop.type === 'resource'
        ? stop.change.name === page.resource
        : !!page.settings;
  const named = stops.findIndex((stop) => stop.id === asked);
  if (named >= 0 && onPage(stops[named])) return named;
  return stops.findIndex(onPage);
}

/** The ops that change each part of a card, by their kind. */
const PART_OPS: Record<StopPart['kind'], readonly OpKind[]> = {
  card: ['cards.create', 'cards.remove', 'cards.importCsv'],
  moved: [
    'cards.move',
    'cards.rankAfter',
    'cards.rankFirst',
    'cards.rebalance',
    'cards.rebalanceAll',
  ],
  field: [
    'cards.edit',
    'cards.editField',
    'cards.transition',
    'cards.runAction',
    'cards.addLabel',
    'cards.removeLabel',
  ],
  link: ['cards.addLink', 'cards.removeLink'],
  attachment: [
    'cards.addAttachment',
    'cards.removeAttachment',
    'cards.renameAttachment',
  ],
  content: ['cards.edit', 'changes.apply'],
};

/**
 * Who changed a part of a card, each once. The change list does not say
 * which op made which change, so these are the authors of the ops of the
 * kinds that change that part, or of every op of the card when none is.
 */
export function partAuthors(card: CardChange, part: StopPart): ActorRef[] {
  const kinds = PART_OPS[part.kind];
  const matching = card.ops.filter((op) => kinds.includes(op.kind));
  const authors = new Map<string, ActorRef>();
  for (const op of matching.length > 0 ? matching : card.ops) {
    authors.set(actorKey(op.actor), op.actor);
  }
  return [...authors.values()];
}

/** A run of a line: text kept, added or removed. */
export type WordRun = { kind: 'same' | 'added' | 'removed'; text: string };

// Above this many words in two lines, a word diff costs too much: the line
// shows as removed and added.
const WORD_DIFF_LIMIT = 4000;

/**
 * The words that changed from one line to another: the longest common
 * run of words stays, the rest is removed from the first or added in the
 * second. Spaces are words, so the runs join back to the lines.
 */
export function wordDiff(before: string, after: string): WordRun[] {
  const a = before.split(/(\s+)/).filter((word) => word !== '');
  const b = after.split(/(\s+)/).filter((word) => word !== '');
  if (a.length * b.length > WORD_DIFF_LIMIT * WORD_DIFF_LIMIT) {
    return [
      { kind: 'removed', text: before },
      { kind: 'added', text: after },
    ].filter((run) => run.text !== '') as WordRun[];
  }
  // lengths[i][j]: the longest common run of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i] === b[j]
          ? lengths[i + 1][j + 1] + 1
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const runs: WordRun[] = [];
  const push = (kind: WordRun['kind'], text: string) => {
    const last = runs[runs.length - 1];
    if (last?.kind === kind) last.text += text;
    else runs.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i]);
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      push('removed', a[i++]);
    } else {
      push('added', b[j++]);
    }
  }
  while (i < a.length) push('removed', a[i++]);
  while (j < b.length) push('added', b[j++]);
  return runs;
}

/**
 * A line of the source with changes: unchanged, added or removed whole, or
 * changed, with the words that changed. `block` numbers the runs of
 * changed lines from 0; unchanged lines have none.
 */
export type SourceRow = {
  kind: 'same' | 'added' | 'removed' | 'changed';
  runs: WordRun[];
  /** Line number in the changeset; unset for a removed line. */
  line?: number;
  block?: number;
};

/**
 * The whole source of a card from its line diff: a removed line followed
 * by an added line is one changed line, with its words marked, and the
 * other removed and added lines stay as they are.
 */
export function sourceRows(lines: readonly ContentLine[]): SourceRow[] {
  const rows: SourceRow[] = [];
  let block = -1;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind === 'same') {
      rows.push({
        kind: 'same',
        runs: [{ kind: 'same', text: line.text }],
        line: line.after,
      });
      index++;
      continue;
    }
    block++;
    const removed: ContentLine[] = [];
    const added: ContentLine[] = [];
    while (index < lines.length && lines[index].kind !== 'same') {
      (lines[index].kind === 'removed' ? removed : added).push(lines[index]);
      index++;
    }
    const paired = Math.min(removed.length, added.length);
    for (let each = 0; each < paired; each++) {
      rows.push({
        kind: 'changed',
        runs: wordDiff(removed[each].text, added[each].text),
        line: added[each].after,
        block,
      });
    }
    for (const line of removed.slice(paired)) {
      rows.push({
        kind: 'removed',
        runs: [{ kind: 'removed', text: line.text }],
        block,
      });
    }
    for (const line of added.slice(paired)) {
      rows.push({
        kind: 'added',
        runs: [{ kind: 'added', text: line.text }],
        line: line.after,
        block,
      });
    }
  }
  return rows;
}

/** How many runs of changed lines a source has, and how many changed lines. */
export function sourceChangeCounts(rows: readonly SourceRow[]): {
  changes: number;
  lines: number;
} {
  let changes = 0;
  let lines = 0;
  for (const row of rows) {
    if (row.block === undefined) continue;
    changes = Math.max(changes, row.block + 1);
    lines++;
  }
  return { changes, lines };
}
