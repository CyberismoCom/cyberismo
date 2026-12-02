// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { parseCardsConfig } from '../../../src/infra/paths/cards-config.js';

describe('parseCardsConfig', () => {
  const valid = { cardKeyPrefix: 'abc', name: 'Abc', modules: [] };

  it('returns valid content', () => {
    expect(parseCardsConfig(valid, 'origin')).toEqual(valid);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'abc'],
    ['a prefix that is not a string', { ...valid, cardKeyPrefix: 5 }],
    ['a name that is not a string', { ...valid, name: ['Abc'] }],
    ['a prefix with a traversal', { ...valid, cardKeyPrefix: '..' }],
    ['modules that are not a list', { ...valid, modules: {} }],
    ['a module entry that is not an object', { ...valid, modules: [null] }],
    [
      'a module name with a traversal',
      { ...valid, modules: [{ name: '../evil', location: 'x' }] },
    ],
    [
      'a module name with a slash',
      { ...valid, modules: [{ name: 'ev/il', location: 'x' }] },
    ],
    [
      'a module name that is not a string',
      { ...valid, modules: [{ name: 5, location: 'x' }] },
    ],
  ])('refuses %s', (_, content) => {
    expect(() => parseCardsConfig(content, 'origin')).toThrow("'origin'");
  });
});
