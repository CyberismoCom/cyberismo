// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, test } from 'vitest';
import {
  allows,
  SearchUnavailableError,
  type CardSearch,
  type Permits,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import type { CardSearchResult, SearchFilterOptions } from '@cyberismo/model';

import { createApp } from '../src/app.js';
import { MockAuthProvider, mockRolePolicy } from '../src/auth/mock.js';

// What the route handed the directory's search.
let calls: { args: unknown[]; permits: Permits }[] = [];
let fail: Error | undefined;

const RESULT: CardSearchResult = {
  hits: [
    {
      project: 'decision',
      key: 'decision_5',
      title: 'Decision',
      titleHighlights: [[0, 8]],
      cardType: 'decision/cardTypes/decision',
      cardTypeLabel: 'Decision',
      workflowState: 'Draft',
      stateCategory: 'initial' as CardSearchResult['hits'][0]['stateCategory'],
      matched: ['title'],
    },
  ],
  total: 1,
  stale: false,
};
const OPTIONS: SearchFilterOptions = { cardTypes: [], states: [], labels: [] };

const search: CardSearch = {
  query: async (request, permitsFor) => {
    calls.push({ args: [request], permits: permitsFor('decision') });
    if (fail) throw fail;
    return RESULT;
  },
  filters: async (request, permitsFor) => {
    calls.push({ args: [request], permits: permitsFor('decision') });
    return OPTIONS;
  },
  catchUpInBackground: () => {},
};

const app = createApp(
  new MockAuthProvider(),
  { search } as unknown as ProjectDirectory,
  mockRolePolicy,
);

const post = (url: string, body: unknown) =>
  app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  calls = [];
  fail = undefined;
});

describe('POST /api/search', () => {
  test("answers with the directory's search, under the user's permits", async () => {
    const body = {
      text: 'decision',
      projects: ['decision'],
      filters: [
        { on: 'state', anyOf: [{ category: 'active' }, { name: 'Draft' }] },
        {
          on: 'field',
          name: 'decision/fieldTypes/due',
          dataType: 'date',
          between: ['2026-01-01', null],
        },
      ],
      prefix: true,
      limit: 5,
      offset: 10,
    };
    const response = await post('/api/search', body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(RESULT);
    expect(calls[0].args).toEqual([body]);
    expect(allows(calls[0].permits, { action: 'project.read' })).toBe(true);
  });

  test('refuses a malformed body with 400', async () => {
    const response = await post('/api/search', { text: 'x', limit: 101 });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test('answers 503 when search is not available', async () => {
    fail = new SearchUnavailableError();
    const response = await post('/api/search', { text: 'x' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'search-unavailable',
    });
  });
});

describe('POST /api/search/filters', () => {
  test("answers with the directory's filter options", async () => {
    const response = await post('/api/search/filters', {
      projects: ['decision'],
      cardTypes: ['decision/cardTypes/decision'],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(OPTIONS);
    expect(calls[0].args).toEqual([
      { projects: ['decision'], cardTypes: ['decision/cardTypes/decision'] },
    ]);
  });

  test('refuses a malformed body with 400', async () => {
    const response = await post('/api/search/filters', { cardTypes: 'x' });
    expect(response.status).toBe(400);
  });
});
