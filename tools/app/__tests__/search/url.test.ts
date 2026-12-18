// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  MAX_LOADED,
  parseSearchParams,
  toRequest,
  toSearchParams,
  type SearchState,
} from '@/pages/search/url';

const state: SearchState = {
  q: 'due report',
  projects: ['alpha', 'beta'],
  types: ['base/cardTypes/page', 'base/cardTypes/task'],
  labels: ['audit', 'q3'],
  states: ['Draft', '@active'],
  fields: [
    {
      on: 'field',
      name: 'base/fieldTypes/owner',
      dataType: 'person',
      anyOf: ['alice@example.com'],
    },
    {
      on: 'field',
      name: 'base/fieldTypes/due',
      dataType: 'date',
      between: ['2026-12-01', null],
    },
  ],
  n: 150,
};

describe('search URL', () => {
  it('round-trips every parameter', () => {
    const params = toSearchParams(state);
    expect(parseSearchParams(new URLSearchParams(params.toString()))).toEqual(
      state,
    );
  });

  it('uses readable parameters', () => {
    const params = toSearchParams(state);
    expect(params.get('projects')).toBe('alpha,beta');
    expect(params.getAll('type')).toEqual(state.types);
    expect(params.getAll('state')).toEqual(['Draft', '@active']);
    expect(params.getAll('f')).toHaveLength(2);
    expect(params.get('n')).toBe('150');
  });

  it('leaves out this project and the first page', () => {
    const params = toSearchParams({
      ...state,
      projects: 'this',
      n: 50,
    });
    expect(params.has('projects')).toBe(false);
    expect(params.has('n')).toBe(false);
    expect(parseSearchParams(params).projects).toBe('this');
    expect(
      parseSearchParams(new URLSearchParams('projects=all')).projects,
    ).toBe('all');
  });

  it('sends a category as a category and a name as a name', () => {
    const request = toRequest(state, 'alpha');
    expect(request.projects).toEqual(['alpha', 'beta']);
    expect(request.filters).toContainEqual({
      on: 'state',
      anyOf: [{ name: 'Draft' }, { category: 'active' }],
    });
  });

  it('sends this project as its prefix, and all projects as none', () => {
    expect(toRequest({ ...state, projects: 'this' }, 'alpha').projects).toEqual(
      ['alpha'],
    );
    expect(
      toRequest({ ...state, projects: 'all' }, 'alpha'),
    ).not.toHaveProperty('projects');
  });

  it('marks a field filter that is not JSON as malformed', () => {
    const parsed = parseSearchParams(new URLSearchParams('q=x&f=%7Bbad'));
    expect(parsed.fields).toEqual([]);
    expect(parsed.malformed).toBe(true);
  });

  it.each([
    ['{"on":"field"}'],
    ['{"on":"field","name":"x","dataType":"integer","between":["a",null]}'],
    ['{"on":"field","name":"x","dataType":"enum","anyOf":[]}'],
    ['{"on":"labels","anyOf":["a"]}'],
    ['{"on":"field","name":"x","dataType":"enum","isEmpty":false}'],
  ])('marks a field filter the search does not take as malformed: %s', (f) => {
    const parsed = parseSearchParams(new URLSearchParams({ q: 'x', f }));
    expect(parsed.fields).toEqual([]);
    expect(parsed.malformed).toBe(true);
  });

  it.each([
    ['Infinity', 50],
    ['NaN', 50],
    ['-5', 50],
    ['120.7', 120],
    ['1e9', MAX_LOADED],
  ])('loads a page at least and at most MAX_LOADED hits: n=%s', (n, want) => {
    expect(parseSearchParams(new URLSearchParams({ n })).n).toBe(want);
  });
});
