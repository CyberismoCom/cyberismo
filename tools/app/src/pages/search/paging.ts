// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { CardSearchHit } from '@cyberismo/model';
import type { PageRange } from '@/lib/api/search';

/** Hits that "Show more" adds, and that a new search loads. */
export const PAGE_SIZE = 50;
/** The most hits one request may ask for. */
export const MAX_LIMIT = 100;

/**
 * The requests that load the first `n` hits. The first `base` hits, those the
 * list opened with (from a link, a reload or Back), come in requests of up to
 * MAX_LIMIT; each "Show more" after that adds a page of PAGE_SIZE.
 */
export function pageRanges(base: number, n: number): PageRange[] {
  const ranges: PageRange[] = [];
  let offset = 0;
  while (offset < base) {
    const limit = Math.min(MAX_LIMIT, base - offset);
    ranges.push({ offset, limit });
    offset += limit;
  }
  while (offset < n) {
    const limit = Math.min(PAGE_SIZE, n - offset);
    ranges.push({ offset, limit });
    offset += limit;
  }
  return ranges;
}

/**
 * The hits of the pages in order, each card once: a card saved between two
 * requests can move to a later page.
 */
export function mergePages(pages: CardSearchHit[][]): CardSearchHit[] {
  const seen = new Set<string>();
  const hits: CardSearchHit[] = [];
  for (const hit of pages.flat()) {
    const id = `${hit.project}/${hit.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    hits.push(hit);
  }
  return hits;
}
