// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { parseCardsConfig } from '../../../src/infra/paths/cards-config.js';

describe('parseCardsConfig', () => {
  const valid = { cardKeyPrefix: 'abc', name: 'Abc', modules: [] };

  it('fills in the fields an older config lacks', () => {
    expect(
      parseCardsConfig({ cardKeyPrefix: 'abc', name: 'Abc' }, 'origin'),
    ).toEqual({ ...valid, description: '', hubs: [] });
  });

  it('keeps unknown fields, such as a legacy module branch', () => {
    const content = {
      ...valid,
      future: { x: 1 },
      modules: [{ name: 'base', location: 'x', branch: 'main' }],
    };
    expect(parseCardsConfig(content, 'origin')).toMatchObject(content);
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
    [
      'a module name with uppercase letters',
      { ...valid, modules: [{ name: 'Base', location: 'x' }] },
    ],
    [
      'a module entry without a name',
      { ...valid, modules: [{ location: 'x' }] },
    ],
    [
      'a prefix longer than 10 letters',
      { ...valid, cardKeyPrefix: 'abcdefghijk' },
    ],
  ])('refuses %s', (_, content) => {
    expect(() => parseCardsConfig(content, 'origin')).toThrow("'origin'");
  });
});
