// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { logToStream } from '@cyberismo/node-common/log';

import {
  DHValidationError,
  SchemaNotFound,
} from '../../../src/shared/exceptions/index.js';
import {
  schemaValidator,
  validateJson,
} from '../../../src/shared/utils/validate.js';

describe('schemaValidator', () => {
  it("sends Ajv's warnings to the logger, not the console", () => {
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });
    onTestFinished(() => logToStream({ stream: { write: () => {} } }));
    const consoleWarn = vi.spyOn(console, 'warn');
    onTestFinished(() => consoleWarn.mockRestore());

    // Non-strict, Ajv ignores an unknown format with a warning.
    schemaValidator().compile({ type: 'string', format: 'no-such-format' });

    // Ajv warns of it once for each pass over the schema.
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({
        level: 40,
        module: 'ajv',
        msg: expect.stringContaining('no-such-format'),
      });
    }
    expect(consoleWarn).not.toHaveBeenCalled();
  });
});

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

  it('reports an unknown schema id', () => {
    expect(() => validateJson({}, { schemaId: 'noSuchSchema' })).toThrow(
      SchemaNotFound,
    );
  });
});
