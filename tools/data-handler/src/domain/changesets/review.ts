// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  CardChange,
  CardHistoryEntry,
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
 * A card change with its review state, and whether the project changed the
 * card's workflow state after the changeset's base.
 */
export function reviewed(
  change: CardChangeCore,
  mark: ReviewMark | undefined,
  stateChangedInProject: boolean,
): CardChange {
  const review = reviewStateOf(change, mark);
  return {
    ...change,
    reviewed: review === 'reviewed',
    review,
    stateChangedInProject,
  };
}

/**
 * The history of a changed card, oldest first: the changes made to it, and
 * its review marks given and taken back. When its mark lapsed, the history
 * says so right after the first change made to it after the mark, or, when
 * no change was made to it since, as made by the last update, in which the
 * project changed what the changeset changes.
 * @param change The card's change, with its review state.
 * @param events The review events of the card, oldest first.
 * @param mark The card's review mark, if it has one.
 * @param updatedAt ISO 8601 time of the changeset's last update.
 */
export function cardHistory(
  change: CardChange,
  events: ReviewEvent[],
  mark: ReviewMark | undefined,
  updatedAt?: string,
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
    entries.push({
      kind: 'review-lapsed',
      at:
        updatedAt !== undefined && compareText(updatedAt, mark.at) > 0
          ? updatedAt
          : mark.at,
      cause: 'update',
    });
  }
  return entries;
}
