// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../src/state/checkout/checkout.js';

/** The folder a card's files live in; cards carry no path. */
export function cardPath(checkout: Checkout, cardKey: string): string {
  return checkout.treeOf(cardKey).pathOf(cardKey);
}
