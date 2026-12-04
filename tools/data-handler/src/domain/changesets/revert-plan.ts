// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  OpKind,
  OpSummary,
  RecordedOp,
  RevertPlan,
  Step,
} from '@cyberismo/model';
import { compareText } from '../../shared/utils/common-utils.js';
import type { CardChangeCore } from './change-list.js';
import { closure } from './dependencies.js';
import { opSummary } from './describe.js';
import { sha1 } from './slot-ids.js';

/** A revert of one card as it is planned, with the ops it leaves out. */
export interface RevertPlanned {
  plan: RevertPlan;
  drop: string[];
}

/**
 * A revert of one card as it is planned; or, when the card changed only
 * through `via`, an op on another card, that op.
 */
export type PlannedRevert = RevertPlanned | { via: OpSummary };

// Op kinds that name the other card they touch, the target of a link,
// without changing it.
const LINK_KINDS = new Set<OpKind>(['cards.addLink', 'cards.removeLink']);

/**
 * Plans the revert of one card: the ops made on the card or that created
 * it are left out of a rebuild onto the same base, and so are the later
 * ops that build on them. The other changed cards those ops changed are
 * undone with it. The plan's id holds the ops it leaves out and the head it
 * was planned on, so a plan made before a later write is told apart.
 * @param steps The changeset's steps, oldest first.
 * @param head Head of the changeset's branch.
 * @param key The card to revert.
 * @param change The card's change, from the change list.
 * @param changed Keys of the cards in the change list: a card an op names
 *   that the changeset does not change, such as a link's target, is not
 *   undone.
 * @param titleOf Title of a card, where known.
 * @returns the plan; or, when no op was made on the card but it changed,
 *   the op on another card that changed it. Undefined when the changeset
 *   neither changes the card nor made an op on it.
 */
export function planRevert(
  steps: Step[],
  head: string,
  key: string,
  change: CardChangeCore | undefined,
  changed: ReadonlySet<string>,
  titleOf: (cardKey: string) => string | undefined = () => undefined,
): PlannedRevert | undefined {
  const placed = steps.flatMap((step) =>
    step.ops
      .filter((op) => op.kind !== 'system.migrate')
      .map((op) => ({ step, op })),
  );
  const own = (op: RecordedOp) =>
    op.cards.includes(key) || op.creates.includes(key);
  const drop = placed.filter(({ op }) => own(op));
  if (drop.length === 0) {
    const via = change?.ops.find((op) => op.via);
    return via ? { via } : undefined;
  }
  const dropIds = drop.map(({ op }) => op.id);
  const dependents = new Set(
    closure(
      placed.map(({ op }) => op),
      dropIds,
    ).map((op) => op.id),
  );
  const collateral = new Set<string>();
  for (const { op } of placed) {
    const dropped = dropIds.includes(op.id);
    if (!dropped && !dependents.has(op.id)) continue;
    // The other cards an op changed are undone with it, such as those its
    // hooks changed and the siblings a rank moved; not the target of a link
    const observed = LINK_KINDS.has(op.kind)
      ? []
      : [...op.observed.updated, ...op.observed.removed];
    for (const each of [
      ...observed,
      ...op.creates,
      // A dependent's own cards are undone with it
      ...(dropped ? [] : op.cards),
    ]) {
      if (changed.has(each)) collateral.add(each);
    }
  }
  collateral.delete(key);
  const summary = ({ step, op }: { step: Step; op: RecordedOp }) =>
    opSummary(step, op, titleOf);
  const planId = sha1(`${[...dropIds].sort(compareText).join(',')}@${head}`);
  return {
    plan: {
      planId,
      drop: drop.map(summary),
      collateral: [...collateral].sort(compareText),
      dependents: placed.filter(({ op }) => dependents.has(op.id)).map(summary),
    },
    drop: dropIds,
  };
}
