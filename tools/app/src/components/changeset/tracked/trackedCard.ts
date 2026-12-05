// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  CalculationLink,
  CardChange,
  CardDiff,
  JsonValue,
  LinkRef,
} from '@cyberismo/model';
import {
  cardStops,
  partAuthors,
  stopId,
  type ChangeStop,
} from '@/lib/trackedChanges';

/**
 * A card of the changeset as the card view shows it while changes are
 * highlighted: what the changeset does to it, its diff once read, and the
 * change the user is at, if it is on this card.
 */
export interface TrackedCard {
  change: CardChange;
  diff?: CardDiff;
  stops: ChangeStop[];
  /** The id of the change the user is at, if it is on this card. */
  current?: string;
  /** How the changeset names cards and fields. */
  labels: ChangeLabels;
  /** The cards that the changeset deletes. */
  deleted: ReadonlySet<string>;
}

/** How the changes of a changeset name cards and fields. */
export interface ChangeLabels {
  titleOf: (key: string) => string;
  fieldLabel: (name: string) => string;
}

export function trackedCard(
  change: CardChange,
  diff: CardDiff | undefined,
  current: string | undefined,
  labels: ChangeLabels,
  deleted: ReadonlySet<string>,
): TrackedCard {
  const stops = cardStops(change);
  return {
    change,
    labels,
    deleted,
    diff: diff?.change.key === change.key ? diff : undefined,
    stops,
    current: stops.some((stop) => stop.id === current) ? current : undefined,
  };
}

/** What the card view marks on one changed thing. */
export interface TrackedMark {
  /** The id of its change, which the page scrolls to. */
  stop: string;
  authors: ActorRef[];
  /** Whether the user is at this change now. */
  current: boolean;
}

function mark(tracked: TrackedCard, stop: ChangeStop): TrackedMark {
  return {
    stop: stop.id,
    authors: stop.type === 'card' ? partAuthors(tracked.change, stop.part) : [],
    current: tracked.current === stop.id,
  };
}

/**
 * The change of a field, with its value before. A new card has no marks
 * on single fields: everything on it is new.
 */
export function fieldChange(
  tracked: TrackedCard | undefined,
  name: string,
): (TrackedMark & { before: JsonValue }) | undefined {
  if (!tracked || tracked.change.kind === 'created') return undefined;
  const stop = tracked.stops.find(
    (each) =>
      each.type === 'card' &&
      each.part.kind === 'field' &&
      each.part.name === name,
  );
  if (!stop || stop.type !== 'card' || stop.part.kind !== 'field') {
    return undefined;
  }
  return { ...mark(tracked, stop), before: stop.part.before };
}

/** The changed fields of a card, by name. */
export function changedFieldNames(tracked: TrackedCard | undefined): string[] {
  if (!tracked || tracked.change.kind === 'created') return [];
  return tracked.stops.flatMap((stop) =>
    stop.type === 'card' && stop.part.kind === 'field' ? [stop.part.name] : [],
  );
}

const sameLink = (ref: LinkRef, link: CalculationLink) =>
  ref.linkType === link.linkType &&
  ref.cardKey === link.key &&
  (ref.linkDescription ?? '') === (link.linkDescription ?? '');

/**
 * The change of a link that the card shows: added, or removed when the
 * card shows the project's links, as a deleted card does.
 */
export function linkChange(
  tracked: TrackedCard | undefined,
  link: CalculationLink,
): (TrackedMark & { change: 'added' | 'removed' }) | undefined {
  if (!tracked) return undefined;
  for (const change of ['added', 'removed'] as const) {
    const ref = tracked.change.links[change].find((each) =>
      sameLink(each, link),
    );
    const stop =
      ref &&
      tracked.stops.find(
        (each) => each.id === linkStopId(tracked.change.key, ref, change),
      );
    if (stop) return { ...mark(tracked, stop), change };
  }
  return undefined;
}

const linkStopId = (key: string, link: LinkRef, change: 'added' | 'removed') =>
  stopId(key, { kind: 'link', link, change });

/**
 * The links that the changeset removed from the card and that the card
 * does not show, with their marks.
 */
export function removedLinks(
  tracked: TrackedCard | undefined,
  shown: readonly CalculationLink[],
): (TrackedMark & { link: LinkRef })[] {
  if (!tracked) return [];
  return tracked.change.links.removed
    .filter((link) => !shown.some((each) => sameLink(link, each)))
    .map((link) => ({
      link,
      ...mark(
        tracked,
        tracked.stops.find(
          (stop) => stop.id === linkStopId(tracked.change.key, link, 'removed'),
        )!,
      ),
    }));
}

/** The changes of the card's attachments, as the card lists them. */
export function attachmentChanges(
  tracked: TrackedCard | undefined,
): (TrackedMark & { name: string; change: 'added' | 'removed' | 'changed' })[] {
  if (!tracked) return [];
  return tracked.stops.flatMap((stop) =>
    stop.type === 'card' && stop.part.kind === 'attachment'
      ? [
          {
            ...mark(tracked, stop),
            name: stop.part.name,
            change: stop.part.change,
          },
        ]
      : [],
  );
}

/** The change of the card's content, if it has one. */
export function contentChange(
  tracked: TrackedCard | undefined,
): TrackedMark | undefined {
  const stop = tracked?.stops.find(
    (each) => each.type === 'card' && each.part.kind === 'content',
  );
  return tracked && stop ? mark(tracked, stop) : undefined;
}

/** The change of the whole card or of its place, if it has one. */
export function cardMark(tracked: TrackedCard): TrackedMark | undefined {
  const stop = tracked.stops.find(
    (each) =>
      each.type === 'card' &&
      (each.part.kind === 'card' || each.part.kind === 'moved'),
  );
  return stop ? mark(tracked, stop) : undefined;
}

/**
 * The look of a changed thing that the user is at: an outline, so that
 * "Next change" shows where it went.
 */
export function currentSx(current: boolean) {
  return current
    ? {
        outline: '2px solid',
        outlineColor: 'primary.outlinedBorder',
        outlineOffset: '2px',
        borderRadius: 'sm',
      }
    : {};
}

/**
 * The bar in the margin of a changed row or line: dark, so that it shows
 * a change without colour. `inset` is how far, in px, the row is from the
 * edge of its box, where the bar goes; it can differ by breakpoint.
 */
export function changeBarSx(inset: number | { xs: number; sm: number }) {
  return {
    position: 'relative',
    '&::before': {
      content: '""',
      position: 'absolute',
      top: 0,
      bottom: 0,
      left:
        typeof inset === 'number' ? -inset : { xs: -inset.xs, sm: -inset.sm },
      width: '2px',
      bgcolor: 'text.secondary',
    },
  } as const;
}
