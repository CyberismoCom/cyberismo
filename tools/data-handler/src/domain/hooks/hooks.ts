// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ClingoFactBuilder } from '../../infra/engine/clingo-fact-builder.js';
import { errorFunction } from '../../shared/utils/error-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import {
  addFieldValue,
  applyEffects,
  checkEffects,
  effectRule,
  quoted,
  removeFieldValue,
  setField,
  solveEffects,
  transition,
  type ApplyOptions,
  type CheckedEffect,
  type Trigger,
} from '../actions/index.js';

const logger = getChildLogger({ module: 'hooks' });

// A (card, transition) pair as the visited map of a user operation holds it.
const pair = (card: string, transition: string) => `${card}:${transition}`;

/**
 * The (card, transition) pairs a user operation has run or tried, each with
 * whether a hook performed it. One map serves every trigger of the
 * operation.
 */
export type Visited = Map<string, boolean>;

/**
 * Whether a hook of a user operation has already performed what a trigger
 * is: an action's transition is then in place. A transition the action ran
 * itself runs again when the action repeats it.
 * @param visited The visited map the operation gives runHooks.
 */
export function performed(visited: Visited, trigger: Trigger): boolean {
  return (
    trigger.kind === 'transition' &&
    visited.get(pair(trigger.card, trigger.transition)) === true
  );
}

// The hooks a logic program may declare: the predicate of each, and the kind
// of effect it asks for. The predicate takes the card and the transition
// that set off the hook, then the arguments of the effect.
const HOOKS = [
  { predicate: 'onTransitionSetField', effect: setField },
  { predicate: 'onTransitionAddFieldValue', effect: addFieldValue },
  { predicate: 'onTransitionRemoveFieldValue', effect: removeFieldValue },
  { predicate: 'onTransitionExecuteTransition', effect: transition },
];

// The program that derives a trigger's hook effects from the HOOKS the
// project's logic programs declare: the one definition of what a hook sets
// off. The hooks of a created card are those of the transition that creates
// a card in its workflow. Deny rules are not read here; each effect meets
// them when it is checked and applied, as an action's effects do.
function hookProgram(trigger: Trigger): string {
  // The rules of the hooks declared for a card and transition, written as
  // `on`, once `given` holds.
  const rules = (given: string, on: string) =>
    HOOKS.map(({ predicate, effect }) =>
      effectRule(effect, (args) => `${given}${predicate}(${on}, ${args})`),
    );
  if (trigger.kind === 'transition') {
    return rules('', `${trigger.card}, ${quoted(trigger.transition)}`).join(
      '\n',
    );
  }
  return [
    ...trigger.cards.map((key) =>
      new ClingoFactBuilder('createdCard').addLiteralArgument(key).build(),
    ),
    ...rules(
      'createdCard(New), field(New, "cardType", Type), field(Type, "workflow", Workflow), workflowTransition(Workflow, Create, "", _), ',
      'New, Create',
    ),
  ].join('\n');
}

// Lenient application, logging each failure with its trigger.
const lenient = (trigger: Trigger): ApplyOptions => ({
  onFailure: (atom, error) =>
    logger.warn(
      { trigger, atom, error: errorFunction(error) },
      'Hook effect skipped',
    ),
});

// The checked effects of a trigger's hooks. Each effect that cannot be read
// or checked is logged and left out; only a failed program leaves out all.
async function hookEffects(
  checkout: Checkout,
  trigger: Trigger,
): Promise<CheckedEffect[]> {
  if (trigger.kind === 'creation' && trigger.cards.length === 0) return [];
  let pending;
  try {
    pending = await solveEffects(
      checkout,
      hookProgram(trigger),
      HOOKS.map(({ effect }) => effect),
      false,
    );
  } catch (error) {
    logger.warn(
      { trigger, error: errorFunction(error) },
      'Hook query failed; hooks skipped',
    );
    return [];
  }
  const { checked, refused } = checkEffects(checkout, pending, true);
  for (const { atom, reason } of refused) {
    logger.warn({ trigger, atom, error: reason }, 'Hook effect skipped');
  }
  return checked;
}

/**
 * Runs the hooks of a trigger and their cascade, breadth-first. A trigger's
 * effects are solved once, right after it; its field updates are applied
 * leniently, then its transitions are queued in atom order. Each queued
 * transition is applied leniently, then its own hooks run. A (card,
 * transition) pair runs at most once per user operation, counting the
 * triggering transitions.
 *
 * Never throws: an effect that cannot be applied is logged and skipped.
 * Runs inside a write.
 * @param visited The (card, transition) pairs the user operation has run
 *   or tried; one map for every trigger of the operation.
 */
export async function runHooks(
  checkout: Checkout,
  trigger: Trigger,
  visited: Visited = new Map(),
): Promise<void> {
  if (trigger.kind === 'transition') {
    const key = pair(trigger.card, trigger.transition);
    if (!visited.has(key)) visited.set(key, false);
  }
  // Each queued transition, what it sets off and the trigger whose hook
  // asked for it.
  const queue: {
    trigger: Trigger;
    effect: CheckedEffect;
    next: Extract<Trigger, { kind: 'transition' }>;
  }[] = [];

  const consume = async (trigger: Trigger) => {
    const updates: CheckedEffect[] = [];
    for (const effect of await hookEffects(checkout, trigger)) {
      const next = effect.trigger?.([]);
      if (next?.kind === 'transition') {
        queue.push({ trigger, effect, next });
      } else {
        updates.push(effect);
      }
    }
    await applyEffects(checkout, updates, lenient(trigger));
  };

  await consume(trigger);
  while (queue.length > 0) {
    const { trigger, effect, next } = queue.shift()!;
    const key = pair(next.card, next.transition);
    if (visited.has(key)) {
      logger.warn(
        { trigger, atom: effect.atom },
        'Hook transition already run in this operation; check module calculations for cycles',
      );
      continue;
    }
    visited.set(key, false);
    await applyEffects(checkout, [effect], {
      ...lenient(trigger),
      afterTrigger: async (applied) => {
        visited.set(key, true);
        await consume(applied);
      },
    });
  }
}
