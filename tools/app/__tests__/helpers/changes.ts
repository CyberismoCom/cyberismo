// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ActorRef, CardChange, OpSummary } from '@cyberismo/model';

/** The person who made the changes, unless a test says another. */
export const ann: ActorRef = { kind: 'user', id: 'ann', name: 'Ann Example' };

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
