// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A static site's search: the exported project's SQLite index, opened in
// memory with sqlite-wasm and searched with the server's own query and hit
// code from @cyberismo/model. Loaded only when a static site searches
// (static-search.ts), so the app's main bundle does not carry it.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import type {
  CardSearchResult,
  SearchFilterOptions,
  SearchFiltersRequest,
  SearchRequest,
} from '@cyberismo/model';
import { buildHit } from '@cyberismo/model/search/match';
import { parseQuery } from '@cyberismo/model/search/query';
import {
  parseSearchRequest,
  searchFiltersSchema,
} from '@cyberismo/model/search/request';
import {
  exportedFilterOptions,
  exportedHits,
  proxyDatabase,
} from '@cyberismo/model/search/sqlite-export';
import {
  search,
  type SearchDatabase,
} from '@cyberismo/model/search/sqlite-sql';
import { ApiCallError } from '../swr';

// The first bytes of a gzip stream.
const GZIP = [0x1f, 0x8b];

// The index file's bytes. Many hosts send .gz files as they are; one that
// sends it with Content-Encoding: gzip has the browser unpack it already.
async function download(prefix: string): Promise<Uint8Array> {
  const response = await fetch(
    `/search/${encodeURIComponent(prefix)}.sqlite.gz`,
  );
  if (!response.ok)
    throw new ApiCallError(response, 'The search index did not load');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== GZIP[0] || bytes[1] !== GZIP[1]) return bytes;
  const unpacked = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(unpacked).arrayBuffer());
}

/**
 * Opens the index of the project `prefix`: read-only and in memory, so the
 * site needs no OPFS, nor the headers that would need.
 */
export async function openIndex(prefix: string): Promise<SearchDatabase> {
  const [sqlite3, bytes] = await Promise.all([
    sqlite3InitModule(),
    download(prefix),
  ]);
  const { capi, wasm, oo1 } = sqlite3;
  const db = new oo1.DB(':memory:');
  const pointer = wasm.allocFromTypedArray(bytes);
  db.checkRc(
    capi.sqlite3_deserialize(
      db.pointer!,
      'main',
      pointer,
      bytes.byteLength,
      bytes.byteLength,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY,
    ),
  );
  // A search's SQL varies with its filters: nothing is kept prepared.
  return proxyDatabase((sql, params) => {
    const statement = db.prepare(sql);
    try {
      if (params.length) statement.bind(params as never);
      const rows: unknown[][] = [];
      while (statement.step()) rows.push(statement.get([]));
      return rows;
    } finally {
      statement.finalize();
    }
  });
}

// The request as the server's schema makes it; a request it refuses fails
// as the server's 400 does.
function parsed<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new ApiCallError(new Response(null, { status: 400 }), 'Malformed');
  }
}

/** A page of the project's cards that match `request`, as the server gives it. */
export async function searchIndex(
  db: SearchDatabase,
  prefix: string,
  request: SearchRequest,
): Promise<CardSearchResult> {
  // The site holds one project: the request's scope is that project.
  const query = parsed(() =>
    parseSearchRequest({ ...request, projects: [prefix] }),
  );
  const found = await search(db, { ...query, projects: [prefix] });
  const words = parseQuery(query.text, query.prefix);
  const hits = (await exportedHits(db, found.hits)).map((row) => ({
    project: prefix,
    key: row.key,
    title: row.title,
    cardType: row.cardType,
    cardTypeLabel: row.cardTypeLabel,
    workflowState: row.workflowState,
    stateCategory: row.stateCategory,
    ...buildHit(words, row.key, row.title, row.parts),
  }));
  return { hits, total: found.total, stale: false };
}

/** What the filter menus offer for `request`'s card types. */
export async function filtersOf(
  db: SearchDatabase,
  prefix: string,
  request: SearchFiltersRequest,
): Promise<SearchFilterOptions> {
  const { cardTypes } = parsed(() =>
    searchFiltersSchema.parse({ ...request, projects: [prefix] }),
  );
  return exportedFilterOptions(db, cardTypes);
}
