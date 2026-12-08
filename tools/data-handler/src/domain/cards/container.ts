// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../state/checkout/checkout.js';
import { CardNotFoundError } from '../../shared/exceptions/index.js';

/** Where a card is kept: in the project, or in one of its templates. */
export type CardContainer = 'project' | 'templates';

/** The container of the card `cardKey`; undefined when no tree holds it. */
export function containerOf(
  checkout: Checkout,
  cardKey: string,
): CardContainer | undefined {
  const tree = checkout.keyRegistry.ownerOf(cardKey);
  if (!tree) {
    return undefined;
  }
  return tree.kind === 'project' ? 'project' : 'templates';
}

/**
 * Refuses with CardNotFoundError a card that is not in `container`, or that
 * no tree holds. No card (undefined) is not refused.
 */
export function assertInContainer(
  checkout: Checkout,
  cardKey: string | undefined,
  container: CardContainer,
): void {
  if (cardKey !== undefined && containerOf(checkout, cardKey) !== container) {
    throw new CardNotFoundError(cardKey, container);
  }
}
