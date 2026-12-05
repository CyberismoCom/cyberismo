// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ActorRef,
  CardChange,
  ChangeSetInfo,
  OpSummary,
  StopQuestion,
} from '@cyberismo/model';

/** The person who made the changes, unless a test says another. */
export const ann: ActorRef = { kind: 'user', id: 'ann', name: 'Ann Example' };

/** The user of the app, who owns the changeset. */
export const me = { kind: 'user' as const, id: 'me', name: 'Me Myself' };

/**
 * An open changeset of the user's, which they work in, with one of its
 * twelve cards reviewed, unless `overrides` say otherwise.
 */
export function changeSetInfo(
  overrides: Partial<ChangeSetInfo> = {},
): ChangeSetInfo {
  return {
    id: 'cs000001',
    title: 'Explain changesets',
    owner: me,
    created: '2026-12-03T10:00:00.000Z',
    branch: 'cyberismo/changesets/cs000001',
    base: 'abc',
    status: 'active',
    active: true,
    behind: false,
    updating: false,
    reviewProgress: { reviewed: 1, cards: 12 },
    ...overrides,
  };
}

/** An op of a changeset, as the review and its questions show it. */
export const op = (id: string, actor: ActorRef = ann): OpSummary => ({
  op: id,
  step: `s-${id}`,
  commit: 'c',
  kind: 'cards.edit',
  summary: `Change ${id}`,
  actor,
  at: '2026-12-03T14:02:00.000Z',
});

/**
 * A card of a change list: its content modified by one op, not reviewed,
 * unless `overrides` say otherwise.
 */
export function card(
  key: string,
  overrides: Partial<CardChange> = {},
): CardChange {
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

/**
 * A question of an update about one op, at the first of ten steps: the
 * project transitioned the card, and the change can be applied, unless
 * `overrides` say otherwise.
 */
export function question(
  id: string,
  overrides: Partial<StopQuestion> = {},
): StopQuestion {
  return {
    id,
    reason: 'transitioned',
    ops: [op(`${id}-op`)],
    dependents: [],
    project: { before: null, after: null },
    details: {},
    choices: ['apply', 'skip'],
    canApply: true,
    position: { step: 1, steps: 10 },
    message: `Question ${id}`,
    ...overrides,
  };
}
