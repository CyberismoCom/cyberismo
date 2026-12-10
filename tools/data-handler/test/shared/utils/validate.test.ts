// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  DHValidationError,
  DomainError,
} from '../../../src/shared/exceptions/index.js';
import { validateJson } from '../../../src/shared/utils/validate.js';

describe('validateJson', () => {
  // The asset schemas point at their own $defs and at each other. Those refs
  // have to resolve, or every validation reports an unrelated error.
  it('follows a $ref into the same schema', () => {
    expect(() =>
      validateJson(
        { cardKeyPrefix: 'Not A Prefix', name: 'x', schemaVersion: 1 },
        { schemaId: 'cardsConfigSchema' },
      ),
    ).toThrow(DHValidationError);
    validateJson(
      { cardKeyPrefix: 'decision', name: 'x', schemaVersion: 1 },
      { schemaId: 'cardsConfigSchema' },
    );
  });

  it('follows a $ref into another schema', () => {
    const hub = (name: string) => ({
      description: 'A hub',
      displayName: 'Hub',
      version: 1,
      modules: [{ name, location: 'https://example.test/module.git' }],
    });

    expect(() =>
      validateJson(hub('Not A Prefix'), { schemaId: 'hubSchema' }),
    ).toThrow(DHValidationError);
    validateJson(hub('mini'), { schemaId: 'hubSchema' });
  });

  it('accepts a schema id with or without a leading slash', () => {
    const config = { cardKeyPrefix: 'decision', name: 'x', schemaVersion: 1 };
    validateJson(config, { schemaId: 'cardsConfigSchema' });
    validateJson(config, { schemaId: '/cardsConfigSchema' });
  });

  // A missing schema is a bug in the assets, not the caller's input.
  it('reports an unknown schema id as a plain error', () => {
    let thrown: unknown;
    try {
      validateJson({}, { schemaId: 'noSuchSchema' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(DomainError);
    expect((thrown as Error).message).toBe(
      'Schema with id noSuchSchema not found',
    );
  });
});
