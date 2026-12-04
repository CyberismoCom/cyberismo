// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import type { RecordedOp, SlotId } from '@cyberismo/model';
import { cardSlot, type OpSpec } from '../../domain/changesets/index.js';
import { tagMethod } from '../../shared/utils/method-tags.js';
import { KeyTape } from '../../state/cards/card-keys.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { ReplayContext } from './replay-context.js';

/** Tag of a method that a changeset records; see methodTags(). */
export const RECORDED = Symbol('recorded');

// Set while a recorded call runs: the public write calls it makes belong
// to its op.
const insideOp = new AsyncLocalStorage<true>();

// The checkout an API class works on.
function checkoutOfInstance(instance: object): Checkout {
  const { checkout } = instance as { checkout?: Checkout };
  if (!checkout) {
    throw new Error('@recorded: the instance has no checkout');
  }
  return checkout;
}

// The slots in order, each once.
function unique(slots: SlotId[]): SlotId[] {
  return [...new Set(slots)];
}

/**
 * Records each outermost call of a public write method on a changeset as an
 * op of the running write. Put it directly under `@write`, so it runs inside
 * the lock and the write's record. On a checkout without a changeset, and
 * for calls made inside another recorded call, it only calls the method.
 *
 * The spec resolves the arguments and names the slots before the method
 * runs. The key tape of the call, the cards it changed and the keys it
 * created are taken from the run. Nothing is recorded for a call that
 * throws. It throws only what the method, or its plan, throws.
 *
 * A call that a rebuild makes again (see ReplayContext) keeps the id of its
 * op and plays the op's key tape, so it creates its cards with the same
 * keys; the write keeps the id of its step.
 * @param spec How the method is recorded.
 */
export function recorded<Args extends unknown[]>(
  spec: OpSpec<Args>,
): <This extends object, Return>(
  target: (this: This, ...args: Args) => Promise<Return>,
) => (this: This, ...args: Args) => Promise<Return> {
  return function <This extends object, Return>(
    target: (this: This, ...args: Args) => Promise<Return>,
  ) {
    const wrapper = async function (
      this: This,
      ...args: Args
    ): Promise<Return> {
      const checkout = checkoutOfInstance(this);
      if (!checkout.changeSet || insideOp.getStore()) {
        return target.call(this, ...args);
      }
      const tx = checkout.lock.currentTx();
      if (!tx) {
        throw new Error('@recorded: the method runs outside a write');
      }

      const plan = await spec.plan(checkout, args);
      const replay = ReplayContext.current();
      if (replay) {
        if (plan.kind !== replay.op.original.kind) {
          throw new Error(
            `@recorded: replaying '${replay.op.original.kind}' ran '${plan.kind}'`,
          );
        }
        tx.stepId = replay.stepId;
      }
      const existed = plan.cards.filter((cardKey) =>
        checkout.keyRegistry.has(cardKey),
      );
      const opCards = {
        updated: new Set<string>(),
        removed: new Set<string>(),
      };
      tx.opCards = opCards;
      let scope;
      try {
        scope = await insideOp.run(true, () =>
          KeyTape.scope(
            replay ? { play: replay.op.original.keyTape } : { record: true },
            () => target.call(this, ...args),
          ),
        );
      } finally {
        tx.opCards = undefined;
      }

      const creates = scope.tape
        .flatMap((entry) => entry.keys)
        .filter((cardKey) => checkout.keyRegistry.has(cardKey));
      const observed = {
        updated: [...opCards.updated].sort(),
        removed: [...opCards.removed].sort(),
      };
      const settled =
        spec.settle?.({ result: scope.result, observed, creates }) ?? {};
      const op: RecordedOp = {
        v: 1,
        id: replay?.op.original.id ?? randomUUID(),
        kind: plan.kind,
        args: plan.args,
        cards: plan.cards,
        reads: unique([
          ...existed.flatMap((cardKey) => [
            cardSlot(cardKey, 'exists'),
            cardSlot(cardKey, 'state'),
          ]),
          ...plan.reads,
          ...(settled.reads ?? []),
        ]),
        writes: unique([
          ...plan.writes,
          ...(settled.writes ?? []),
          ...creates.map((cardKey) => cardSlot(cardKey, 'exists')),
        ]),
        creates,
        keyTape: scope.tape,
        observed,
        ...(settled.result !== undefined ? { result: settled.result } : {}),
      };
      tx.ops.push(op);
      if (replay) {
        replay.op.replayed = op;
        replay.op.fresh = scope.fresh;
        replay.op.unused = scope.unused;
      }
      return scope.result;
    };
    tagMethod(wrapper, target, RECORDED);
    return wrapper;
  };
}
