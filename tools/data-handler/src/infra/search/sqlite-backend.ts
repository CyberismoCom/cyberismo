// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The OSS search backend: it runs model's SQLite index SQL
// (@cyberismo/model/search/sqlite-sql) on the cache database. Rows are
// keyed by each project's (prefix, real path).
import type {
  SearchBackend,
  SearchDocument,
  SearchDocumentId,
  SearchQuery,
} from '@cyberismo/model';
import {
  deleteDocuments,
  deletePrefix,
  documentHashes,
  indexDocument,
  keepProjects,
  search,
  type SqlSearchProject,
  writeDocuments,
} from '@cyberismo/model/search/sqlite-sql';

import type { CacheDatabase } from '../cache-db.js';

/**
 * The project directory's projects, by prefix: each project's real path.
 * A project is its (prefix, path) pair: rows of other pairs, which an
 * earlier prefix or a project that left may have left in the file, are
 * never read, and only the paths this directory has held are changed.
 */
export type ProjectPaths = () => ReadonlyMap<string, string>;

/**
 * The search backend over `cache`. Its input has passed the model's
 * searchRequestSchema: it checks nothing.
 */
export function sqliteSearchBackend(
  cache: CacheDatabase,
  projectPaths: ProjectPaths,
): SearchBackend {
  return new SqliteSearchBackend(cache, projectPaths);
}

class SqliteSearchBackend implements SearchBackend {
  // Every path this directory has held while the backend ran: rows there
  // are this directory's to change.
  private readonly known = new Set<string>();

  constructor(
    private readonly cache: CacheDatabase,
    private readonly projectPaths: ProjectPaths,
  ) {}

  private paths() {
    const paths = this.projectPaths();
    for (const path of paths.values()) this.known.add(path);
    return paths;
  }

  private pathOf(project: string) {
    const path = this.paths().get(project);
    if (path === undefined)
      throw new Error(`Project '${project}' is not in this directory`);
    return path;
  }

  // The directory's current projects among `prefixes`.
  private scope(prefixes: string[]): SqlSearchProject[] {
    const paths = this.paths();
    return prefixes.flatMap((prefix) => {
      const path = paths.get(prefix);
      return path === undefined ? [] : [{ prefix, path }];
    });
  }

  async upsert(documents: SearchDocument[]) {
    if (documents.length === 0) return;
    // Words are made before the write lock is taken.
    const rows = documents.map((document) =>
      indexDocument(document, this.pathOf(document.project)),
    );
    await this.cache.write((db) => writeDocuments(db, rows));
  }

  async remove(ids: SearchDocumentId[]) {
    const keys = new Map<string, string[]>();
    for (const { project, key } of ids)
      keys.set(project, [...(keys.get(project) ?? []), key]);
    const projects = this.scope([...keys.keys()]);
    if (projects.length === 0) return;
    await this.cache.write(async (db) => {
      for (const project of projects)
        await deleteDocuments(db, project, keys.get(project.prefix)!);
    });
  }

  async removeProject(project: string) {
    this.paths();
    const known = [...this.known];
    await this.cache.write((db) => deletePrefix(db, project, known));
  }

  async reconcile(keep: string[]) {
    const kept = this.scope(keep);
    const gone = [...this.known].filter(
      (path) => !kept.some((project) => project.path === path),
    );
    await this.cache.write((db) => keepProjects(db, kept, gone));
  }

  async knownHashes(project: string) {
    const [scoped] = this.scope([project]);
    if (scoped === undefined) return new Map<string, string>();
    return this.cache.read((db) => documentHashes(db, scoped));
  }

  async search(query: SearchQuery) {
    const projects = this.scope(query.projects);
    return this.cache.read((db) => search(db, { ...query, projects }));
  }
}
