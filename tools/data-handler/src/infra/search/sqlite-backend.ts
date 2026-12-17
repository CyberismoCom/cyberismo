// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The OSS search backend: tables in the per-user cache database. An
// ordinary FTS5 table holds the stems of each part and the raw words, and
// keeps its own copy of them, so an upsert deletes a row by rowid and
// inserts it again with the bm25 statistics exact. Beside it, docs,
// labels and field_values hold the filter and order data, keyed by each
// project's real path: two folders can hold projects with one prefix.
import { and, eq, ne, sql } from 'drizzle-orm';
import {
  docs,
  fieldValues,
  fts,
  inJson,
  labels,
  search,
} from '@cyberismo/model/search/sqlite-sql';
import { stems, words } from '@cyberismo/model/search/text';

import { DHValidationError } from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { type CacheDatabase, type CacheDb, openCacheDb } from '../cache-db.js';
import { meta, projects } from '../cache-db/schema.js';
import {
  MAX_SEARCH_LIMIT,
  type SearchBackend,
  type SearchDocument,
  type SearchDocumentId,
  type SearchField,
  type SearchQuery,
} from './search-backend.js';
import { SEARCH_TABLES } from './search-tables.gen.js';

/**
 * The version of the search tables. Any change to them, or to how text
 * becomes words (the tokenizer, the stemmer), needs a new version: a file
 * with a lower one has its search tables dropped and created again, and
 * catch-up fills them.
 */
export const SEARCH_VERSION = 1;

// Every table the search versions have created, dropped before creating.
const SEARCH_TABLE_NAMES = ['fts', 'labels', 'field_values', 'docs'];

/**
 * The project directory's projects, by prefix: each project's real path.
 * A project is its (prefix, path) pair: rows of other pairs, which another
 * folder or an earlier prefix may have left in the shared file, are never
 * read, and only the paths this directory has held are ever changed.
 */
export type ProjectPaths = () => ReadonlyMap<string, string>;

const versionOf = async (db: CacheDb) => {
  const [row] = await db
    .select({ version: meta.version })
    .from(meta)
    .where(eq(meta.name, 'search'));
  return row?.version ?? 0;
};

async function createTables(db: CacheDb) {
  for (const table of SEARCH_TABLE_NAMES)
    await db.run(sql.raw(`DROP TABLE IF EXISTS ${table}`));
  for (const migration of SEARCH_TABLES)
    for (const statement of migration.sql) await db.run(sql.raw(statement));
  await db
    .insert(meta)
    .values({ name: 'search', version: SEARCH_VERSION })
    .onConflictDoUpdate({
      target: meta.name,
      set: { version: SEARCH_VERSION },
    });
}

/**
 * The search backend over `cache`. A file with older search tables has
 * them created again. A file whose search tables a newer build made is
 * left alone: the search tables are then kept in memory, empty at start.
 */
export async function sqliteSearchBackend(
  cache: CacheDatabase,
  projectPaths: ProjectPaths,
): Promise<SearchBackend> {
  const backend = new SqliteSearchBackend(cache, projectPaths);
  // Read first: a file that is current never waits for the write lock.
  const version = await cache.read(versionOf);
  if (version > SEARCH_VERSION) await backend.toMemory();
  else if (version < SEARCH_VERSION) await backend.write(async () => {});
  return backend;
}

// The rows of one field, as [name, type, s, n]: one per value, a list
// giving one per item.
function fieldRows(field: SearchField) {
  const values = Array.isArray(field.value)
    ? field.value.length > 0
      ? field.value
      : [null]
    : [field.value === '' ? null : field.value];
  return values.map((value) => [
    field.name,
    field.dataType,
    typeof value === 'string' ? value : null,
    typeof value === 'number' || typeof value === 'boolean' ? +value : null,
  ]);
}

// The FTS5 row: the key lower-case, each other part as its stems, and the
// raw words of every part but the key, which the last word's prefix reads.
function ftsRow(document: SearchDocument) {
  const parts = {
    title: document.title,
    content: document.content,
    fields: document.fields.map((field) => field.text).join(' '),
    links: document.links,
    rendered: document.rendered,
  };
  const stemmed = (text: string) => stems(text).join(' ');
  return {
    key: document.key.toLowerCase(),
    title: stemmed(parts.title),
    content: stemmed(parts.content),
    fields: stemmed(parts.fields),
    links: stemmed(parts.links),
    rendered: stemmed(parts.rendered),
    raw: words(Object.values(parts).join(' ')).join(' '),
  };
}

const isCount = (value: number, max = Infinity) =>
  Number.isInteger(value) && value >= 0 && value <= max;

class SqliteSearchBackend implements SearchBackend {
  // Every path this directory has held while the backend ran: rows there
  // are this directory's to change.
  private readonly known = new Set<string>();

  constructor(
    private cache: CacheDatabase,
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

  /** Keeps the search tables in memory from now on. */
  async toMemory() {
    getChildLogger({ module: 'search' }).warn(
      `The search index in ${this.cache.location} is from a newer version of Cyberismo; keeping the index in memory`,
    );
    this.cache = await openCacheDb({ location: ':memory:' });
    await this.cache.write(createTables);
  }

  /**
   * Runs `work` in one write transaction, after checking the search
   * version in it: another process may have changed the file since.
   */
  async write(work: (db: CacheDb) => Promise<void>) {
    const done = await this.cache.write(async (db) => {
      const version = await versionOf(db);
      if (version > SEARCH_VERSION) return false;
      if (version < SEARCH_VERSION) await createTables(db);
      await work(db);
      return true;
    });
    if (done) return;
    await this.toMemory();
    await this.cache.write(work);
  }

  async upsert(documents: SearchDocument[]) {
    if (documents.length === 0) return;
    // Words are made before the write lock is taken: other processes wait
    // for it.
    const rows = documents.map((document) => ({
      doc: {
        path: this.pathOf(document.project),
        prefix: document.project,
        key: document.key,
        hash: document.hash,
        title: document.title,
        cardType: document.cardType,
        state: document.workflowState,
        category: document.stateCategory,
      },
      words: ftsRow(document),
      labels: JSON.stringify(document.labels),
      fields: JSON.stringify(document.fields.flatMap(fieldRows)),
    }));
    await this.write(async (db) => {
      for (const { doc } of rows)
        await db
          .insert(projects)
          .values({ path: doc.path, prefix: doc.prefix })
          .onConflictDoUpdate({
            target: projects.path,
            set: { prefix: doc.prefix },
          });
      for (const row of rows) {
        const [{ id }] = await db
          .insert(docs)
          .values(row.doc)
          .onConflictDoUpdate({ target: [docs.path, docs.key], set: row.doc })
          .returning({ id: docs.id });
        await db.delete(fts).where(eq(fts.rowid, id));
        await db.delete(labels).where(eq(labels.doc, id));
        await db.delete(fieldValues).where(eq(fieldValues.doc, id));
        await db.insert(fts).values({ rowid: id, ...row.words });
        // Lists go in as one JSON parameter, however long they are.
        await db.run(
          sql`INSERT INTO ${labels} (doc, label) SELECT ${id}, value FROM json_each(${row.labels})`,
        );
        await db.run(
          sql`INSERT INTO ${fieldValues} (doc, name, type, s, n) SELECT ${id}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(${row.fields})`,
        );
      }
    });
  }

  // Deleting a docs row deletes its FTS5 row (a trigger), its labels and
  // its field values (foreign keys).
  async remove(ids: SearchDocumentId[]) {
    const paths = this.paths();
    const byProject = new Map<string, string[]>();
    for (const { project, key } of ids)
      if (paths.has(project))
        byProject.set(project, [...(byProject.get(project) ?? []), key]);
    if (byProject.size === 0) return;
    await this.write(async (db) => {
      for (const [project, keys] of byProject)
        await db
          .delete(docs)
          .where(
            and(
              eq(docs.prefix, project),
              eq(docs.path, paths.get(project)!),
              inJson(docs.key, keys),
            ),
          );
    });
  }

  async removeProject(project: string) {
    this.paths();
    const known = [...this.known];
    await this.write(async (db) => {
      await db
        .delete(docs)
        .where(and(eq(docs.prefix, project), inJson(docs.path, known)));
    });
  }

  async reconcile(keep: string[]) {
    const paths = this.paths();
    const kept = keep.flatMap((prefix) => {
      const path = paths.get(prefix);
      return path === undefined ? [] : [{ prefix, path }];
    });
    const gone = [...this.known].filter(
      (path) => !kept.some((project) => project.path === path),
    );
    await this.write(async (db) => {
      // A kept project's path drops the rows of its earlier prefixes; a
      // path no kept project holds left the directory, with all its rows.
      for (const { prefix, path } of kept)
        await db
          .delete(docs)
          .where(and(eq(docs.path, path), ne(docs.prefix, prefix)));
      await db.delete(projects).where(inJson(projects.path, gone));
    });
  }

  async knownHashes(project: string) {
    const path = this.paths().get(project);
    if (path === undefined) return new Map<string, string>();
    const rows = await this.cache.read((db) =>
      db
        .select({ key: docs.key, hash: docs.hash })
        .from(docs)
        .where(and(eq(docs.prefix, project), eq(docs.path, path))),
    );
    return new Map(rows.map((row) => [row.key, row.hash]));
  }

  async search(query: SearchQuery) {
    if (!isCount(query.limit, MAX_SEARCH_LIMIT) || !isCount(query.offset))
      throw new DHValidationError(
        `A search takes a whole limit from 0 to ${MAX_SEARCH_LIMIT} and a whole offset of 0 or more; they were ${query.limit} and ${query.offset}`,
      );
    const paths = this.paths();
    return this.cache.read((db) =>
      search(db, {
        text: query.text,
        prefix: query.prefix,
        projects: query.projects.flatMap((prefix) => {
          const path = paths.get(prefix);
          return path === undefined ? [] : [{ prefix, path }];
        }),
        filters: query.filters,
        limit: query.limit,
        offset: query.offset,
      }),
    );
  }
}
