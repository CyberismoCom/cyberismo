// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { CardSearchHit } from '@cyberismo/model';
import { mergePages, pageRanges } from '@/pages/search/paging';

const hit = (key: string, project = 'docs') =>
  ({ project, key }) as CardSearchHit;

describe('paging', () => {
  it('loads the first page in one request', () => {
    expect(pageRanges(50, 50)).toEqual([{ offset: 0, limit: 50 }]);
    expect(pageRanges(100, 100)).toEqual([{ offset: 0, limit: 100 }]);
  });

  it('loads n over 100 in several requests', () => {
    expect(pageRanges(250, 250)).toEqual([
      { offset: 0, limit: 100 },
      { offset: 100, limit: 100 },
      { offset: 200, limit: 50 },
    ]);
  });

  it('adds a page of 50 for each "Show more"', () => {
    expect(pageRanges(50, 150)).toEqual([
      { offset: 0, limit: 50 },
      { offset: 50, limit: 50 },
      { offset: 100, limit: 50 },
    ]);
  });

  it('shows each card once, in the order of the pages', () => {
    expect(
      mergePages([
        [hit('a'), hit('b')],
        [hit('b'), hit('c'), hit('a', 'other')],
      ]),
    ).toEqual([hit('a'), hit('b'), hit('c'), hit('a', 'other')]);
  });
});
