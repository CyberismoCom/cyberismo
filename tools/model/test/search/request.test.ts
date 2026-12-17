// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, expectTypeOf, it } from 'vitest';

import type { SearchFilter } from '../../src/interfaces/search.js';
import {
  type ParsedSearchRequest,
  parseSearchRequest,
} from '../../src/search/request.js';

const field = (filter: object) => ({
  text: '',
  filters: [{ on: 'field', name: 'p/fieldTypes/f', ...filter }],
});

describe('search request', () => {
  it('gives filters the port takes', () => {
    expectTypeOf<
      NonNullable<ParsedSearchRequest['filters']>[number]
    >().toExtend<SearchFilter>();
  });

  it('takes a whole limit from 0 to 100 and a whole offset of 0 or more', () => {
    for (const page of [
      { limit: 0, offset: 0 },
      { limit: 100, offset: 5 },
    ])
      expect(parseSearchRequest({ text: 'a', ...page })).toEqual({
        text: 'a',
        ...page,
      });
    for (const page of [
      { limit: 101 },
      { limit: -1 },
      { limit: 1.5 },
      { limit: NaN },
      { offset: -1 },
      { offset: 1.5 },
      { offset: NaN },
    ])
      expect(() => parseSearchRequest({ text: 'a', ...page })).toThrow();
  });

  it('makes true and false as text booleans for a boolean field', () => {
    expect(
      parseSearchRequest(
        field({ dataType: 'boolean', anyOf: ['true', 'false', true] }),
      ).filters,
    ).toEqual([
      {
        on: 'field',
        name: 'p/fieldTypes/f',
        dataType: 'boolean',
        anyOf: [true, false, true],
      },
    ]);
  });

  it('takes the filters each data type has', () => {
    for (const filter of [
      { dataType: 'enum', anyOf: ['a'] },
      { dataType: 'list', anyOf: ['a'] },
      { dataType: 'person', anyOf: ['a@b.c'] },
      { dataType: 'integer', between: [1, null] },
      { dataType: 'number', between: [null, 0.3] },
      { dataType: 'date', between: ['2026-01-01', '2026-02-01'] },
      { dataType: 'dateTime', isEmpty: true },
      { dataType: 'shortText', isEmpty: false },
    ])
      expect(() => parseSearchRequest(field(filter))).not.toThrow();
    for (const filter of [
      { on: 'cardType', anyOf: ['p/cardTypes/a'] },
      { on: 'labels', anyOf: ['x'] },
      { on: 'state', anyOf: [{ name: 'Open' }, { category: 'closed' }] },
    ])
      expect(() =>
        parseSearchRequest({ text: '', filters: [filter] }),
      ).not.toThrow();
  });

  it('refuses a filter its data type does not take', () => {
    for (const filter of [
      { dataType: 'boolean', anyOf: ['yes'] },
      { dataType: 'enum', anyOf: [] },
      { dataType: 'number', anyOf: ['1'] },
      { dataType: 'dateTime', between: ['2026-01-01', null] },
      { dataType: 'number', between: ['a', null] },
      { dataType: 'integer', between: [NaN, null] },
      { dataType: 'shortText', anyOf: ['a'] },
    ])
      expect(() => parseSearchRequest(field(filter))).toThrow();
    for (const filter of [
      { on: 'labels', anyOf: [] },
      { on: 'state', anyOf: [{ category: 'done' }] },
      { on: 'nothing', anyOf: ['a'] },
    ])
      expect(() =>
        parseSearchRequest({ text: '', filters: [filter] }),
      ).toThrow();
  });
});
