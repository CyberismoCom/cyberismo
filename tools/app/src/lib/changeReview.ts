// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the review page of a changeset shows of its change list: the rows of
 * the list, how a search and the filters narrow them, how the keys move
 * the selection, and the lines of a content diff. Pure helpers; the page
 * and its components are in `components/changeset/`.
 */

import type { TFunction } from 'i18next';
import type {
  ActorRef,
  CardChange,
  CardHistoryEntry,
  ChangeCounts,
  ChangeList,
  ContentLine,
  JsonValue,
  Notice,
  OpSummary,
  ResourceChange,
} from '@cyberismo/model';

/** One row of the change list: a changed card, a resource file or the settings. */
export type ReviewItem =
  | { type: 'card'; id: string; change: CardChange }
  | { type: 'resource'; id: string; change: ResourceChange }
  | { type: 'settings'; id: string };

/** The id of a row, as the URL and the list name it. */
export const reviewItemId = {
  card: (key: string) => `card:${key}`,
  resource: (path: string) => `resource:${path}`,
  settings: 'settings',
} as const;

/** The rows of the list, configuration first, as the change list sorts them. */
export function reviewSections(changes: ChangeList): {
  configuration: ReviewItem[];
  cards: ReviewItem[];
} {
  return {
    configuration: [
      ...(changes.settingsChanged
        ? [{ type: 'settings', id: reviewItemId.settings } as const]
        : []),
      ...changes.resources.map((change): ReviewItem => ({
        type: 'resource',
        id: reviewItemId.resource(change.path),
        change,
      })),
    ],
    cards: changes.cards.map((change): ReviewItem => ({
      type: 'card',
      id: reviewItemId.card(change.key),
      change,
    })),
  };
}

/** What the review filter shows. */
export type ReviewFilter =
  | 'all'
  | 'toReview'
  | 'reviewed'
  | 'changedAfterReview'
  | 'stateChangedInProject';

export const REVIEW_FILTERS: readonly ReviewFilter[] = [
  'all',
  'toReview',
  'reviewed',
  'changedAfterReview',
  'stateChangedInProject',
];

/**
 * How many changes a filter shows, from the counts of the change list, so
 * that the filter and the headers of the list say the same numbers.
 */
export function filterCount(
  counts: ChangeCounts,
  filter: ReviewFilter,
): number {
  switch (filter) {
    case 'all':
      return counts.cards + counts.configuration;
    case 'toReview':
      return counts.notReviewed + counts.changedAfterReview;
    case 'reviewed':
      return counts.reviewed;
    case 'changedAfterReview':
      return counts.changedAfterReview;
    case 'stateChangedInProject':
      return counts.stateChangedInProject;
  }
}

/**
 * Whether a row is in a filter. Configuration has no review mark, so only
 * the filter of all changes shows it.
 */
export function inFilter(item: ReviewItem, filter: ReviewFilter): boolean {
  if (filter === 'all') return true;
  if (item.type !== 'card') return false;
  const { review, stateChangedInProject } = item.change;
  switch (filter) {
    case 'toReview':
      return review !== 'reviewed';
    case 'reviewed':
      return review === 'reviewed';
    case 'changedAfterReview':
      return review === 'changed-after-review';
    case 'stateChangedInProject':
      return stateChangedInProject;
  }
}

/** Tells apart the authors of changes: a person, and each agent of theirs. */
export function actorKey(actor: ActorRef): string {
  return actor.agent ? `${actor.id}/agent/${actor.agent.name}` : actor.id;
}

/** The authors of the changes to cards, each once, in the order they first acted. */
export function authorsOf(changes: ChangeList): ActorRef[] {
  const authors = new Map<string, ActorRef>();
  for (const card of changes.cards) {
    for (const op of card.ops) {
      const key = actorKey(op.actor);
      if (!authors.has(key)) authors.set(key, op.actor);
    }
  }
  return [...authors.values()];
}

/**
 * Whether an author made a change to the row. The change list does not
 * say who changed configuration, so a chosen author hides it.
 */
export function byAuthor(item: ReviewItem, author: string | null): boolean {
  if (author === null) return true;
  return (
    item.type === 'card' &&
    item.change.ops.some((op) => actorKey(op.actor) === author)
  );
}

/** Whether a search finds a row: in its title, key, path or resource name. */
export function matchesSearch(
  item: ReviewItem,
  query: string,
  settingsTitle = '',
): boolean {
  const words = query.trim().toLocaleLowerCase();
  if (!words) return true;
  const texts =
    item.type === 'card'
      ? [item.change.title, item.change.key, item.change.path]
      : item.type === 'resource'
        ? [item.change.name ?? '', item.change.path]
        : [settingsTitle];
  return texts.some((text) => text.toLocaleLowerCase().includes(words));
}

/** The keys that move the selection in the change list. */
export type ListKey = 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

/**
 * The row that a key selects: the next or previous one, stopping at the
 * ends, or the first or last one.
 */
export function moveSelection(
  ids: readonly string[],
  current: string | undefined,
  key: ListKey,
): string | undefined {
  if (ids.length === 0) return undefined;
  const at = current === undefined ? -1 : ids.indexOf(current);
  switch (key) {
    case 'Home':
      return ids[0];
    case 'End':
      return ids[ids.length - 1];
    case 'ArrowDown':
      return ids[at < 0 ? 0 : Math.min(at + 1, ids.length - 1)];
    case 'ArrowUp':
      return ids[at < 0 ? 0 : Math.max(at - 1, 0)];
  }
}

/**
 * The next card after `current` that is not reviewed as it is now, from the
 * top again after the last one; undefined when every card is reviewed.
 */
export function nextToReview(
  items: readonly ReviewItem[],
  current: string | undefined,
): string | undefined {
  const at =
    current === undefined ? -1 : items.findIndex((item) => item.id === current);
  for (let step = 1; step <= items.length; step++) {
    const item = items[(at + step + items.length) % items.length];
    if (item.type === 'card' && item.change.review !== 'reviewed') {
      return item.id;
    }
  }
  return undefined;
}

/** How many lines a content diff adds and removes. */
export function lineCounts(lines: readonly ContentLine[]): {
  added: number;
  removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === 'added') added++;
    else if (line.kind === 'removed') removed++;
  }
  return { added, removed };
}

/** A row of a content diff: a line, or unchanged lines folded away. */
export type DiffRow =
  | { type: 'line'; line: ContentLine }
  | { type: 'folded'; start: number; lines: ContentLine[] };

/**
 * The rows of a content diff with the unchanged lines far from a change
 * folded away: `context` unchanged lines stay on each side of a change.
 * A fold of a single line is not worth it, so that line stays.
 */
export function foldUnchanged(
  lines: readonly ContentLine[],
  context = 3,
): DiffRow[] {
  const near = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.kind === 'same') return;
    const from = Math.max(0, index - context);
    const to = Math.min(lines.length - 1, index + context);
    for (let each = from; each <= to; each++) near[each] = true;
  });
  const rows: DiffRow[] = [];
  let index = 0;
  while (index < lines.length) {
    if (near[index]) {
      rows.push({ type: 'line', line: lines[index] });
      index++;
      continue;
    }
    const start = index;
    while (index < lines.length && !near[index]) index++;
    const run = lines.slice(start, index);
    if (run.length === 1) rows.push({ type: 'line', line: run[0] });
    else rows.push({ type: 'folded', start, lines: run });
  }
  return rows;
}

/**
 * A field value as text, or null for an empty one. Lists are joined, and
 * other structured values are written as JSON.
 */
export function fieldValueText(value: JsonValue): string | null {
  if (value === null || value === '') return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value
      .map((each) =>
        typeof each === 'object' && each !== null
          ? JSON.stringify(each)
          : String(each),
      )
      .join(', ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

// Fields that the app keeps itself and that change only with another
// change: when the card was made, from which template, and when its
// workflow state last changed.
const BOOKKEEPING_FIELDS = new Set([
  'createdAt',
  'templateCardKey',
  'lastTransitioned',
]);

/** The changed fields of a card that a review shows: not the bookkeeping. */
export function reviewedFields<T extends { name: string }>(fields: T[]): T[] {
  return fields.filter((field) => !BOOKKEEPING_FIELDS.has(field.name));
}

/** The last part of a field's name, such as `owner` of `base/fieldTypes/owner`. */
export function shortFieldName(name: string): string {
  return name.split('/').pop() ?? name;
}

// The locale of the dates and times of changesets: in English, the day
// before the month and the 24-hour clock, as in "3 Dec, 14:02".
function dateLocale(language: string): string {
  return language === 'en' ? 'en-GB' : language;
}

/** A day, such as "3 Dec", with the year when it is not this year. */
export function formatDay(iso: string, language: string): string {
  const date = new Date(iso);
  return new Intl.DateTimeFormat(dateLocale(language), {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== new Date().getFullYear() && {
      year: 'numeric',
    }),
  }).format(date);
}

/** A time of day, such as "14:02". */
export function formatTime(iso: string, language: string): string {
  return new Intl.DateTimeFormat(dateLocale(language), {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** The actor of the latest change to a card, if it has one. */
export function latestActor(change: CardChange): ActorRef | undefined {
  return change.ops[change.ops.length - 1]?.actor;
}

/** An entry of a card's history as it shows: a change has its lapsed mark under it. */
export type HistoryRow =
  | { kind: 'op'; op: OpSummary; lapsed: boolean }
  | Exclude<CardHistoryEntry, { kind: 'op' }>;

/**
 * The entries of a card's history to show: a review mark that a change
 * made lapse goes under that change, and every other entry shows as it is.
 */
export function historyEntries(history: CardHistoryEntry[]): HistoryRow[] {
  const rows: HistoryRow[] = [];
  const ops = new Map<string, { kind: 'op'; op: OpSummary; lapsed: boolean }>();
  for (const entry of history) {
    if (entry.kind === 'op') {
      const row = { kind: 'op' as const, op: entry.op, lapsed: false };
      ops.set(entry.op.op, row);
      rows.push(row);
    } else if (
      entry.kind === 'review-lapsed' &&
      entry.cause === 'change' &&
      entry.op !== undefined &&
      ops.has(entry.op)
    ) {
      ops.get(entry.op)!.lapsed = true;
    } else {
      rows.push(entry);
    }
  }
  return rows;
}

/**
 * What a notice of an update says, with the change it is about and the
 * cards it names.
 */
export function noticeText(
  t: TFunction,
  notice: Notice,
  op: OpSummary | undefined,
  titleOf: (key: string) => string,
): string {
  return t(`changeset.reviewPage.notices.${notice.kind}`, {
    change: op?.summary ?? t('changeset.reviewPage.notices.aChange'),
    cards: notice.cards.map(titleOf).join(', '),
  });
}
