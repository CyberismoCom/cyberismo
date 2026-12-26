// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The OSS search backend: it runs model's SQLite index SQL
// (@cyberismo/model/search/sqlite-sql) on the project directory's cache
// database. Rows are keyed by (prefix, key): prefixes are unique in a
// directory, and each directory has its own file.
import type {
  SearchBackend,
  SearchDocument,
  SearchDocumentId,
  SearchQuery,
} from '@cyberismo/model';
import {
  deleteDocuments,
  documentHashes,
  indexDocument,
  keepProjects,
  search,
  writeDocuments,
} from '@cyberismo/model/search/sqlite-sql';

import type { CacheDatabase } from '../cache-db.js';

/**
 * The search backend over `cache`. Its input has passed the model's
 * searchRequestSchema: it checks nothing.
 */
export function sqliteSearchBackend(cache: CacheDatabase): SearchBackend {
  return {
    async upsert(documents: SearchDocument[]) {
      if (documents.length === 0) return;
      // Words are made before the write lock is taken.
      const rows = documents.map(indexDocument);
      await cache.write((db) => writeDocuments(db, rows));
    },
    async remove(ids: SearchDocumentId[]) {
      if (ids.length === 0) return;
      await cache.write((db) => deleteDocuments(db, ids));
    },
    reconcile: (projects: string[]) =>
      cache.write((db) => keepProjects(db, projects)),
    knownHashes: (project: string) =>
      cache.read((db) => documentHashes(db, project)),
    // The search's SQL varies with its filters: not kept prepared.
    search: (query: SearchQuery) =>
      cache.read((db) => search(db, query), { cacheStatements: false }),
  };
}
