// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { parseQuery } from '../../src/search/query.js';

describe('search query', () => {
  it('gives the words, with quotes, - and OR as plain text', () => {
    expect(parseQuery('"Access control" -policy OR Docs_26')).toEqual({
      words: ['access', 'control', 'policy', 'or', 'docs_26'],
      prefix: false,
    });
  });

  it('makes the last word a prefix only with 2 characters or more', () => {
    expect(parseQuery('plan ba', true).prefix).toBe(true);
    expect(parseQuery('plan b', true).prefix).toBe(false);
    expect(parseQuery('plan ba', false).prefix).toBe(false);
    expect(parseQuery('', true)).toEqual({ words: [], prefix: false });
  });
});
