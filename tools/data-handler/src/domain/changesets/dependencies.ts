// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { OpArg, OpKind, RecordedOp, SlotId } from '@cyberismo/model';
import { slotCards } from './slots.js';
import { cardSlot } from './slot-ids.js';

// Op kinds that set off no hooks, actions or cascades: the other cards they
// touch, such as the target of a link, keep their state. Which ops converge
// with the project (classify.ts) is told from this list too.
const NO_EFFECTS = new Set<OpKind>([
  'cards.move',
  'cards.rankAfter',
  'cards.rankFirst',
  'cards.rebalance',
  'cards.rebalanceAll',
  'cards.edit',
  'cards.editField',
  'cards.addLabel',
  'cards.removeLabel',
  'cards.addLink',
  'cards.removeLink',
  'cards.addAttachment',
  'cards.removeAttachment',
  'cards.renameAttachment',
  'settings.setName',
  'settings.setDescription',
  'settings.setCategory',
]);

/**
 * Whether an op of this kind can change cards other than its own through
 * hooks, actions or cascades.
 */
export function hasEffects(kind: OpKind): boolean {
  return !NO_EFFECTS.has(kind);
}

// Every text in an op's arguments, however deep.
function argTexts(args: OpArg[]): string[] {
  const texts: string[] = [];
  const visit = (value: unknown) => {
    if (typeof value === 'string') {
      texts.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(visit);
    }
  };
  args.forEach(visit);
  return texts;
}

/**
 * What skipped ops leave behind, so that the ops after them that build on
 * them are skipped too, without a question of their own. Each slot and card
 * key remembers the op whose skip took it away first: the root that a
 * dependent op is skipped for.
 */
export class Dependencies {
  private readonly dead = new Map<SlotId, string>();
  private readonly deadKeys = new Map<string, string>();

  /**
   * The op that `op` depends on, if that op was skipped: `op` reads a slot
   * a skipped op wrote, or names a card a skipped op created.
   * @returns the id of the root op; undefined when `op` can run.
   */
  public rootOf(op: RecordedOp): string | undefined {
    for (const slot of op.reads) {
      const root = this.dead.get(slot);
      if (root) return root;
    }
    const keys = [
      ...op.cards,
      ...op.reads.flatMap(slotCards),
      ...argTexts(op.args),
    ];
    for (const key of keys) {
      const root = this.deadKeys.get(key);
      if (root) return root;
    }
    return undefined;
  }

  /**
   * Takes away what a skipped op would have made: the slots it writes, the
   * cards it creates, and the state and existence of the cards its hooks
   * or cascades changed. Its own cards keep their state unless it writes
   * it, so that an edit of the card that does not build on it still runs;
   * so do the other cards an op without effects touched, such as the
   * target of a link.
   * @param op The skipped op.
   * @param root The op it is skipped for: itself, or the op it depends on.
   * @returns a function that undoes this.
   */
  public poison(op: RecordedOp, root: string): () => void {
    const slots = [
      ...op.writes,
      ...(hasEffects(op.kind) ? op.observed.updated : [])
        .filter((key) => !op.cards.includes(key))
        .map((key) => cardSlot(key, 'state')),
      ...op.observed.removed.map((key) => cardSlot(key, 'exists')),
    ];
    const added = slots.filter((slot) => !this.dead.has(slot));
    const keys = op.creates.filter((key) => !this.deadKeys.has(key));
    for (const slot of added) this.dead.set(slot, root);
    for (const key of keys) this.deadKeys.set(key, root);
    return () => {
      for (const slot of added) this.dead.delete(slot);
      for (const key of keys) this.deadKeys.delete(key);
    };
  }
}

/**
 * The ops that skipping `roots` also skips: those after them that build on
 * what they, or another op skipped so, would have made.
 * @param ops Every op, in log order.
 * @param roots Ids of the ops that are skipped.
 * @returns the dependent ops, in log order, without the roots.
 */
export function closure(
  ops: Iterable<RecordedOp>,
  roots: Iterable<string>,
): RecordedOp[] {
  const skipped = new Set(roots);
  const dependencies = new Dependencies();
  const dependents: RecordedOp[] = [];
  for (const op of ops) {
    if (skipped.has(op.id)) {
      dependencies.poison(op, op.id);
      continue;
    }
    const root = dependencies.rootOf(op);
    if (root) {
      dependents.push(op);
      dependencies.poison(op, root);
    }
  }
  return dependents;
}
