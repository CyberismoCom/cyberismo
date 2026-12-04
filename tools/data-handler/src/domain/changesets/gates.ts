// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { PolicyCheckFailure } from '@cyberismo/model';
import { compareText } from '../../shared/utils/common-utils.js';
import type { Checkout } from '../../state/checkout/checkout.js';
import { Validate } from '../validation/validate.js';

// A message without the checkout's folder, which differs between a
// changeset and its project.
function withoutPath(checkout: Checkout, message: string): string {
  return message.split(checkout.basePath).join('.');
}

// The lines of `mine` that `theirs` does not have, each once.
function added(mine: string[], theirs: string[]): string[] {
  const known = new Set(theirs);
  return [...new Set(mine.filter((line) => !known.has(line)))];
}

/**
 * The validation errors of a checkout, one per line, without its folder.
 * Holds the checkout's read lock.
 */
export async function validationErrors(checkout: Checkout): Promise<string[]> {
  const text = await checkout.lock.read(() =>
    Validate.getInstance().validate(checkout.basePath, () => checkout),
  );
  return text
    .split('\n')
    .map((line) => withoutPath(checkout, line).trim())
    .filter((line) => line !== '');
}

/**
 * The validation errors that a changeset has and its project does not.
 * @param changeSet Checkout of the changeset.
 * @param main Checkout of the project.
 */
export async function newValidationErrors(
  changeSet: Checkout,
  main: Checkout,
): Promise<string[]> {
  return added(await validationErrors(changeSet), await validationErrors(main));
}

/**
 * Whether the logic programs of a checkout can be solved together: the
 * whole tree query is run, since programs are parsed only when solved, and
 * two that are each valid can fail together. Holds the read lock.
 * @returns the failure, without the checkout's folder; none when they can.
 */
export async function logicErrors(checkout: Checkout): Promise<string[]> {
  try {
    await checkout.lock.read(() =>
      checkout.calculationEngine.runQuery('tree', 'localApp'),
    );
    return [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [withoutPath(checkout, message)];
  }
}

/**
 * The logic failures that a changeset has and its project does not.
 * @param changeSet Checkout of the changeset.
 * @param main Checkout of the project.
 */
export async function newLogicErrors(
  changeSet: Checkout,
  main: Checkout,
): Promise<string[]> {
  return added(await logicErrors(changeSet), await logicErrors(main));
}

/**
 * The policy checks that the cards of a checkout fail, sorted. None when
 * the logic programs cannot be solved; that is a logic error. Holds the
 * read lock.
 */
export async function policyFailures(
  checkout: Checkout,
): Promise<PolicyCheckFailure[]> {
  let cards;
  try {
    cards = await checkout.lock.read(() =>
      checkout.calculationEngine.runQuery('card', 'localApp'),
    );
  } catch {
    return [];
  }
  return cards
    .flatMap((card) =>
      (card.policyChecks?.failures ?? []).map((failure) => ({
        card: card.key,
        category: failure.category,
        title: failure.title,
      })),
    )
    .sort(
      (a, b) =>
        compareText(a.card, b.card) ||
        compareText(a.category, b.category) ||
        compareText(a.title, b.title),
    );
}

/**
 * The policy checks that fail in `after` and did not in `before`.
 */
export function newPolicyFailures(
  before: PolicyCheckFailure[],
  after: PolicyCheckFailure[],
): PolicyCheckFailure[] {
  const key = (failure: PolicyCheckFailure) =>
    JSON.stringify([failure.card, failure.category, failure.title]);
  const known = new Set(before.map(key));
  return after.filter((failure) => !known.has(key(failure)));
}
