// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { dispatch } from '../../../../src/domain/resources/changes/dispatcher.js';
import { PlainHandler } from '../../../../src/domain/resources/changes/handlers/plain-handler.js';
import { resourceName } from '../../../../src/shared/utils/resource-utils.js';
import type { Checkout } from '../../../../src/state/checkout/checkout.js';

// dispatcher does not touch the Project; pass a stand-in.
const stubProject = undefined as unknown as Checkout;

describe('dispatcher', () => {
  it('names the editable keys when an edit has an unregistered key', () => {
    const ctx = {
      checkout: stubProject,
      warnings: [],
      input: {
        kind: 'edit' as const,
        target: resourceName('test/cardTypes/foo'),
        // No ROUTES row (specific or wildcard) registers this key.
        updateKey: { key: 'noSuchKey' },
        operation: { name: 'change' as const, target: 'Old', to: 'New' },
      },
    };
    expect(() => dispatch(ctx)).toThrow(
      /'noSuchKey' cannot be edited on cardTypes. Editable keys: .*workflow/,
    );
  });

  describe('customFields add/remove routing', () => {
    // Values a card type stops requiring stay dormant on the card, so neither
    // op cascades. Historical sealed log entries carrying them replay through
    // the wildcard row, whose applyCascade() is a no-op.
    for (const op of ['add', 'remove'] as const) {
      it(`'${op}' routes to the wildcard PlainHandler, classification 'none'`, async () => {
        const ctx = {
          checkout: stubProject,
          warnings: [],
          input: {
            kind: 'edit' as const,
            target: resourceName('decision/cardTypes/decision'),
            updateKey: { key: 'customFields' },
            operation: {
              name: op,
              target: { name: 'decision/fieldTypes/responsible' },
            },
          },
        };
        const { handler, classification } = dispatch(ctx);
        expect(handler).toBeInstanceOf(PlainHandler);
        expect(classification).toBe('none');
        // Replaying a sealed entry calls applyCascade() alone. It resolves even
        // against the stub project, so it cannot be reaching for cards.
        await expect(handler.applyCascade(ctx)).resolves.toBeUndefined();
      });
    }
  });
});
