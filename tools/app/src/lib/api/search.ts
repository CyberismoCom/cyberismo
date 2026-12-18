// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef } from 'react';
import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import type {
  CardSearchResult,
  SearchFilterOptions,
  SearchFiltersRequest,
  SearchRequest,
} from '@cyberismo/model';
import { callApi, globalApiPaths } from '../swr';

/** A reply, with the request it answers. */
export interface SearchReply<Request, Result> {
  request: Request;
  result: Result;
}

/** One request of a page of hits. */
export interface PageRange {
  offset: number;
  limit: number;
}

// Each key is one request: SWR shows only the reply to the latest key, and
// keeps the previous reply on screen until it comes. Retry is the user's.
const options = {
  keepPreviousData: true,
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  shouldRetryOnError: false,
};

const search = async (request: SearchRequest) => ({
  request,
  result: await callApi<CardSearchResult>(
    globalApiPaths.search(),
    'POST',
    request,
  ),
});

// Drops a page's range from its request, for comparing with the search.
const noRange = { offset: undefined, limit: undefined };

/** How often a reply that may miss matches is asked for again. */
const STALE_REFRESH_MS = 2000;

/**
 * One page of hits; no request while `request` is null. A stale reply, as
 * while the index catches up, is asked for again until it is not.
 */
export function useSearch(request: SearchRequest | null) {
  return useSWR<SearchReply<SearchRequest, CardSearchResult>>(
    request && ['search', request],
    ([, body]: [string, SearchRequest]) => search(body),
    {
      ...options,
      refreshInterval: (latest) =>
        latest?.result.stale ? STALE_REFRESH_MS : 0,
    },
  );
}

/**
 * The pages of hits that `ranges` ask for, one request each, up to the
 * total. A range added to the end loads only that page.
 */
export function useSearchPages(
  request: SearchRequest | null,
  ranges: PageRange[],
) {
  const pages = useSWRInfinite<SearchReply<SearchRequest, CardSearchResult>>(
    (index, previous: SearchReply<SearchRequest, CardSearchResult> | null) => {
      const range = ranges[index];
      if (!request || !range) return null;
      if (!previous) return ['search', { ...request, ...range }];
      // Pages load in turn, so each asks only for hits the total still has.
      const left = previous.result.total - range.offset;
      if (left <= 0) return null;
      return [
        'search',
        { ...request, ...range, limit: Math.min(range.limit, left) },
      ];
    },
    ([, body]: [string, SearchRequest]) => search(body),
    {
      ...options,
      // Read when a request is first seen: its pages load together.
      initialSize: ranges.length,
      revalidateFirstPage: false,
    },
  );
  // A range added to the same request loads that page.
  const { setSize, mutate } = pages;
  const asked = JSON.stringify(request);
  // A search shown from the cache, as on Back or a return to the page, is
  // asked again once, so the list does not stay as it was.
  const first = pages.data?.[0]?.request;
  const cached = !!first && JSON.stringify({ ...first, ...noRange }) === asked;
  const refreshed = useRef<string>(undefined);
  useEffect(() => {
    if (refreshed.current === asked) return;
    refreshed.current = asked;
    if (cached) void mutate();
  }, [asked, cached, mutate]);
  const sized = useRef({ asked, length: ranges.length });
  useEffect(() => {
    const before = sized.current;
    sized.current = { asked, length: ranges.length };
    if (before.asked === asked && before.length !== ranges.length)
      void setSize(ranges.length);
  }, [asked, ranges.length, setSize]);
  return pages;
}

const filters = async (request: SearchFiltersRequest) => ({
  request,
  result: await callApi<SearchFilterOptions>(
    globalApiPaths.searchFilters(),
    'POST',
    request,
  ),
});

/** What the filter menus offer for these projects and card types. */
export function useSearchFilters(request: SearchFiltersRequest) {
  return useSWR<SearchReply<SearchFiltersRequest, SearchFilterOptions>>(
    ['search/filters', request],
    ([, body]: [string, SearchFiltersRequest]) => filters(body),
    options,
  );
}
