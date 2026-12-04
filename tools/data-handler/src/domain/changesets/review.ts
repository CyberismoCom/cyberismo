// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardChange,
  CardHistoryEntry,
  Notice,
  ReviewState,
} from '@cyberismo/model';
import type { ReviewEvent, ReviewMark } from '../../infra/changesets/store.js';
import { compareText } from '../../shared/utils/common-utils.js';
import type { CardChangeCore } from './change-list.js';

/**
 * What a review mark of a card's change holds on: the change's fingerprint,
 * or 'deleted' for a deleted card, which stays reviewed while it stays
 * deleted.
 */
export function markFingerprint(change: CardChangeCore): string {
  return change.kind === 'deleted' ? 'deleted' : change.fingerprint;
}

/**
 * Whether a changed card is reviewed: marked as it is now, marked before
 * it changed again (the mark lapsed), or not marked.
 * @param change The card's change.
 * @param mark The card's review mark, if it has one.
 */
export function reviewStateOf(
  change: CardChangeCore,
  mark?: ReviewMark,
): ReviewState {
  if (!mark) {
    return 'not-reviewed';
  }
  return mark.fingerprint === markFingerprint(change)
    ? 'reviewed'
    : 'changed-after-review';
}

/**
 * A card change with its review state, whether the project changed the
 * card's workflow state after the changeset's base, and the notices of the
 * changeset's rebuilds that are about it.
 * @param notices What the changeset's rebuilds did differently: those of a
 *   change made to the card, or that name it, are the card's.
 */
export function reviewed(
  change: CardChangeCore,
  mark: ReviewMark | undefined,
  stateChangedInProject: boolean,
  notices: Notice[] = [],
): CardChange {
  const review = reviewStateOf(change, mark);
  const ops = new Set(change.ops.map((op) => op.op));
  return {
    ...change,
    reviewed: review === 'reviewed',
    review,
    stateChangedInProject,
    notices: notices.filter(
      (notice) => ops.has(notice.opId) || notice.cards.includes(change.key),
    ),
  };
}

/** A rebuild of a changeset that can change a card without an op on it. */
export interface Rebuilt {
  /** ISO 8601 time of the rebuild. */
  at: string;
  /** An update onto the project, or the revert of another card. */
  cause: 'update' | 'revert';
}

/**
 * The history of a changed card, oldest first: the changes made to it, and
 * its review marks given and taken back. When its mark lapsed, the history
 * says so right after the first change made to it after the mark, or, when
 * no change was made to it since, as made by the last rebuild after the
 * mark: an update, in which the project changed what the changeset
 * changes, or the revert of another card, which took away a change made to
 * this one too.
 * @param change The card's change, with its review state.
 * @param events The review events of the card, oldest first.
 * @param mark The card's review mark, if it has one.
 * @param rebuilds The changeset's known rebuilds: its last update, and its
 *   reverts.
 */
export function cardHistory(
  change: CardChange,
  events: ReviewEvent[],
  mark: ReviewMark | undefined,
  rebuilds: Rebuilt[] = [],
): CardHistoryEntry[] {
  const lapsedBy =
    change.review === 'changed-after-review' && mark
      ? change.ops.find((op) => compareText(op.at, mark.at) > 0)
      : undefined;
  const entries: CardHistoryEntry[] = [];
  const marks = events.map(
    (event): Exclude<CardHistoryEntry, { kind: 'op' }> =>
      event.action === 'cleared'
        ? { kind: 'review-cleared', at: event.at, by: event.by }
        : { kind: event.action, at: event.at, by: event.by },
  );
  let next = 0;
  for (const op of change.ops) {
    // ISO 8601 times in UTC sort as text
    while (next < marks.length && compareText(marks[next].at, op.at) < 0) {
      entries.push(marks[next++]);
    }
    entries.push({ kind: 'op', op });
    if (op === lapsedBy) {
      entries.push({
        kind: 'review-lapsed',
        at: op.at,
        cause: 'change',
        op: op.op,
      });
    }
  }
  entries.push(...marks.slice(next));
  if (change.review === 'changed-after-review' && mark && !lapsedBy) {
    const last = rebuilds
      .filter((rebuild) => compareText(rebuild.at, mark.at) > 0)
      .sort((a, b) => compareText(a.at, b.at))
      .at(-1);
    entries.push({
      kind: 'review-lapsed',
      at: last?.at ?? mark.at,
      cause: last?.cause ?? 'update',
    });
  }
  return entries;
}
