// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeList,
  MergeCheck,
  MergeRefusal,
  MergeRefusalCode,
} from '@cyberismo/model';

/**
 * Why a changeset cannot be merged now: the first cause that a merge would
 * meet, which is the one the page names. Undefined while the check is not
 * known, or when nothing refuses the merge.
 */
export function mergeCause(
  check: MergeCheck | undefined,
): MergeRefusal | undefined {
  return check?.refusals[0];
}

/** Whether the cause is of the given kind. */
export function isCause(
  cause: MergeRefusal | undefined,
  code: MergeRefusalCode,
): boolean {
  return cause?.code === code;
}

/** The lines of a refusal's details, such as its errors or its files. */
export function detailLines(
  cause: MergeRefusal | undefined,
  name: 'errors' | 'files',
): string[] {
  const value = cause?.details[name];
  return Array.isArray(value)
    ? value.filter((line): line is string => typeof line === 'string')
    : [];
}

/** What a changeset that is busy is busy with, as a merge refusal says. */
export type BusyWith = 'update' | 'revert' | 'merge' | 'discard';

const BUSY_WITH = new Set<string>(['update', 'revert', 'merge', 'discard']);

/** What holds the changeset, for a busy refusal; undefined for others. */
export function busyWith(
  cause: MergeRefusal | undefined,
): BusyWith | undefined {
  if (cause?.code !== 'changeset-busy') return undefined;
  const doing = cause.details.doing;
  return typeof doing === 'string' && BUSY_WITH.has(doing)
    ? (doing as BusyWith)
    : 'update';
}

/** What a problem message is about, so that the page can link to it. */
export type ProblemTarget =
  { kind: 'card'; key: string } | { kind: 'resource'; name: string };

const RESOURCE_TYPES = [
  'calculations',
  'cardTypes',
  'fieldTypes',
  'graphModels',
  'graphViews',
  'linkTypes',
  'reports',
  'skills',
  'templates',
  'workflows',
].join('|');

// A card that a message names, as validation names it: Card 'KEY'.
const CARD = /\bcard '([^'\s/]+)'/i;
// A resource by its name, such as `prefix/calculations/name`.
const RESOURCE = new RegExp(
  `(?:^|[\\s'"(])([A-Za-z0-9_-]+/(?:${RESOURCE_TYPES})/[A-Za-z0-9_.-]+)`,
);
// The program that a logic error is in, as the logic engine names it.
const PROGRAM = /\bprogram '([^']+)'/;

function resourceIn(message: string): string | undefined {
  // A trailing full stop ends the sentence, not the name.
  return message.match(RESOURCE)?.[1]?.replace(/\.+$/, '');
}

/**
 * The card or resource that a validation error is about, from its text,
 * which names a card as `Card 'KEY'` and a resource by its full name.
 * Undefined when the message names neither.
 */
export function problemTarget(message: string): ProblemTarget | undefined {
  const card = message.match(CARD)?.[1];
  if (card) return { kind: 'card', key: card };
  const resource = resourceIn(message);
  return resource ? { kind: 'resource', name: resource } : undefined;
}

/**
 * The logic program that a logic error is in, as the logic program dialog
 * names it: a resource by its full name, a card as `prefix/cards/KEY`.
 * Undefined when the error does not say, such as when the programs fail
 * only together.
 * @param message The error.
 * @param projectPrefix The project, whose prefix names a card's program.
 * @param changes The changes of the changeset, which tell a card key.
 */
export function logicProgramOf(
  message: string,
  projectPrefix: string,
  changes?: ChangeList,
): string | undefined {
  const program = message.match(PROGRAM)?.[1];
  if (program) {
    if (new RegExp(`^[^/]+/(?:${RESOURCE_TYPES})/[^/]+$`).test(program)) {
      return program;
    }
    if (
      changes?.cards.some((card) => card.key === program) ||
      /^[a-z0-9]+_[a-z0-9]+$/.test(program)
    ) {
      return `${projectPrefix}/cards/${program}`;
    }
  }
  return resourceIn(message);
}

/** How many cards of a change list are not reviewed as they are now. */
export function notReviewedCount(changes: ChangeList | undefined): number {
  return changes ? changes.counts.cards - changes.counts.reviewed : 0;
}
