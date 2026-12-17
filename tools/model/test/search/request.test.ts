// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  parseSearchRequest,
  searchFiltersSchema,
} from '../../src/search/request.js';

const field = (filter: object) => ({
  text: '',
  filters: [{ on: 'field', name: 'p/fieldTypes/f', ...filter }],
});

describe('search request', () => {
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

  it('gives a page of 20 from the start unless asked for another', () => {
    expect(parseSearchRequest({ text: 'a' })).toEqual({
      text: 'a',
      limit: 20,
      offset: 0,
    });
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
      { dataType: 'integer', between: [1, 2], isEmpty: true },
      { dataType: 'integer', between: [Infinity, null] },
      { dataType: 'date', between: ['2026-02-30', null] },
      { dataType: 'date', between: ['2026-1-5', null] },
      { dataType: 'date', between: ['2026-01-01T00:00:00Z', null] },
      { dataType: 'enum', anyOf: ['a'], isEmpty: true },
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

  it('gives the same request when its output is parsed again', () => {
    const once = parseSearchRequest({
      text: 'risk',
      filters: [
        { on: 'field', name: 'p/f', dataType: 'boolean', anyOf: ['true'] },
        {
          on: 'field',
          name: 'p/d',
          dataType: 'date',
          between: ['2024-02-29', null],
        },
      ],
    });
    expect(parseSearchRequest(once)).toEqual(once);
  });

  it('bounds the work one search asks for', () => {
    const labels = (n: number) =>
      Array.from({ length: n }, () => ({ on: 'labels', anyOf: ['a'] }));
    expect(() =>
      parseSearchRequest({ text: '', filters: labels(20) }),
    ).not.toThrow();
    expect(() =>
      parseSearchRequest({ text: '', filters: labels(1_000) }),
    ).toThrow();
    expect(() =>
      parseSearchRequest({
        text: '',
        filters: [{ on: 'labels', anyOf: Array(101).fill('a') }],
      }),
    ).toThrow();
    expect(() => parseSearchRequest({ text: 'a '.repeat(32) })).not.toThrow();
    expect(() => parseSearchRequest({ text: 'a '.repeat(33) })).toThrow();
    expect(() => parseSearchRequest({ text: 'a'.repeat(501) })).toThrow();
  });

  it('checks the body of a request for the filter menus', () => {
    expect(
      searchFiltersSchema.parse({
        projects: ['p'],
        cardTypes: ['p/cardTypes/a'],
      }),
    ).toEqual({ projects: ['p'], cardTypes: ['p/cardTypes/a'] });
    expect(() => searchFiltersSchema.parse({ projects: [''] })).toThrow();
    expect(() => searchFiltersSchema.parse({ other: 1 })).toThrow();
  });
});
