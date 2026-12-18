// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A static site has no search server: it answers in the browser from the
// project's exported index (static-engine.ts). The index downloads when
// the browser is idle after the page loads, or at once when a search field
// is first focused; this module holds no more than that, so the engine and
// sqlite-wasm load only then.
import { useEffect, useSyncExternalStore } from 'react';
import type {
  CardSearchResult,
  SearchFilterOptions,
  SearchFiltersRequest,
  SearchRequest,
} from '@cyberismo/model';
import type { SearchDatabase } from '@cyberismo/model/search/sqlite-sql';
import { getConfig } from '../utils';

const indexes = new Map<string, Promise<SearchDatabase>>();
const ready = new Set<string>();
const listeners = new Set<() => void>();

/**
 * The index of the project `prefix`, loading it once. A failed load, as
 * when offline, is tried again by the next call.
 */
export function loadStaticSearch(prefix: string): Promise<SearchDatabase> {
  let index = indexes.get(prefix);
  if (!index) {
    index = import('./static-engine').then((engine) =>
      engine.openIndex(prefix),
    );
    indexes.set(prefix, index);
    index.then(
      () => {
        ready.add(prefix);
        listeners.forEach((listener) => listener());
      },
      () => indexes.delete(prefix),
    );
  }
  return index;
}

/** A page of hits from the project's index. */
export async function staticSearch(
  prefix: string,
  request: SearchRequest,
): Promise<CardSearchResult> {
  const db = await loadStaticSearch(prefix);
  const engine = await import('./static-engine');
  return engine.searchIndex(db, prefix, request);
}

/** The filter options from the project's index. */
export async function staticSearchFilters(
  prefix: string,
  request: SearchFiltersRequest,
): Promise<SearchFilterOptions> {
  const db = await loadStaticSearch(prefix);
  const engine = await import('./static-engine');
  return engine.filtersOf(db, prefix, request);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Whether a search field shows that search is still loading: on a static
 * site, until the project's index is ready.
 */
export function useSearchLoading(prefix: string | undefined): boolean {
  const loaded = useSyncExternalStore(subscribe, () =>
    prefix ? ready.has(prefix) : false,
  );
  return getConfig().staticMode && !!prefix && !loaded;
}

/** On a static site, loads the project's index once the browser is idle. */
export function useLoadSearchWhenIdle(prefix: string | undefined) {
  useEffect(() => {
    if (!getConfig().staticMode || !prefix) return;
    const load = () => void loadStaticSearch(prefix).catch(() => undefined);
    // Safari has no requestIdleCallback.
    if (typeof requestIdleCallback !== 'function') {
      const timer = setTimeout(load, 1000);
      return () => clearTimeout(timer);
    }
    const id = requestIdleCallback(load);
    return () => cancelIdleCallback(id);
  }, [prefix]);
}

/** On a static site, starts loading the project's index at once. */
export function loadSearchNow(prefix: string | undefined) {
  if (getConfig().staticMode && prefix)
    void loadStaticSearch(prefix).catch(() => undefined);
}
