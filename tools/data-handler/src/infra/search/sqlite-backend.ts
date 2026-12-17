// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The OSS search backend: tables in the per-user cache database. An
// ordinary FTS5 table holds the stems of each part and the raw words, and
// keeps its own copy of them, so an upsert deletes a row by rowid and
// inserts it again with the bm25 statistics exact. Beside it, docs,
// labels and field_values hold the filter and order data, keyed by each
// project's real path: two folders can hold projects with one prefix.
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { SQLWrapper } from 'drizzle-orm';
import {
  docs,
  fieldValues,
  fts,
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
 * Rows of other paths, which another folder may share the file with, are
 * neither read nor changed.
 */
export type ProjectPaths = () => ReadonlyMap<string, string>;

const inJson = (column: SQLWrapper, values: string[]) =>
  sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))`;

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
  // Read first: a file that is current never waits for the write lock.
  let version = await cache.read(versionOf);
  if (version < SEARCH_VERSION) {
    version = await cache.write(async (db) => {
      const current = await versionOf(db);
      if (current >= SEARCH_VERSION) return current;
      await createTables(db);
      return SEARCH_VERSION;
    });
  }
  if (version > SEARCH_VERSION) {
    getChildLogger({ module: 'search' }).warn(
      `The search index in ${cache.location} is from a newer version of Cyberismo; keeping the index in memory`,
    );
    cache = await openCacheDb({ location: ':memory:' });
    await cache.write(createTables);
  }
  return new SqliteSearchBackend(cache, projectPaths);
}

// The rows of one field: one per value, a list giving one per item.
function fieldRows(doc: number, field: SearchField) {
  const values = Array.isArray(field.value)
    ? field.value.length > 0
      ? field.value
      : [null]
    : [field.value === '' ? null : field.value];
  return values.map((value) => ({
    doc,
    name: field.name,
    type: field.dataType,
    s: typeof value === 'string' ? value : null,
    n: typeof value === 'number' || typeof value === 'boolean' ? +value : null,
  }));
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

class SqliteSearchBackend implements SearchBackend {
  constructor(
    private readonly cache: CacheDatabase,
    private readonly projectPaths: ProjectPaths,
  ) {}

  // The paths this directory owns.
  private owned() {
    return [...new Set(this.projectPaths().values())];
  }

  private pathOf(project: string) {
    const path = this.projectPaths().get(project);
    if (path === undefined)
      throw new Error(`Project '${project}' is not in this directory`);
    return path;
  }

  async upsert(documents: SearchDocument[]) {
    if (documents.length === 0) return;
    await this.cache.write(async (db) => {
      const prefixes = new Map(
        documents.map((document) => [
          this.pathOf(document.project),
          document.project,
        ]),
      );
      for (const [path, prefix] of prefixes)
        await db
          .insert(projects)
          .values({ path, prefix })
          .onConflictDoUpdate({ target: projects.path, set: { prefix } });
      for (const document of documents) {
        const row = {
          path: this.pathOf(document.project),
          prefix: document.project,
          key: document.key,
          hash: document.hash,
          title: document.title,
          cardType: document.cardType,
          state: document.workflowState,
          category: document.stateCategory,
        };
        const [{ id }] = await db
          .insert(docs)
          .values(row)
          .onConflictDoUpdate({ target: [docs.path, docs.key], set: row })
          .returning({ id: docs.id });
        await db.delete(fts).where(eq(fts.rowid, id));
        await db.delete(labels).where(eq(labels.doc, id));
        await db.delete(fieldValues).where(eq(fieldValues.doc, id));
        await db.insert(fts).values({ rowid: id, ...ftsRow(document) });
        if (document.labels.length > 0)
          await db
            .insert(labels)
            .values(document.labels.map((label) => ({ doc: id, label })));
        const values = document.fields.flatMap((field) => fieldRows(id, field));
        if (values.length > 0) await db.insert(fieldValues).values(values);
      }
    });
  }

  // Deleting a docs row deletes its FTS5 row (a trigger), its labels and
  // its field values (foreign keys).
  async remove(ids: SearchDocumentId[]) {
    if (ids.length === 0) return;
    const owned = this.owned();
    const byProject = new Map<string, string[]>();
    for (const { project, key } of ids)
      byProject.set(project, [...(byProject.get(project) ?? []), key]);
    await this.cache.write(async (db) => {
      for (const [project, keys] of byProject)
        await db
          .delete(docs)
          .where(
            and(
              eq(docs.prefix, project),
              inJson(docs.path, owned),
              inArray(docs.key, keys),
            ),
          );
    });
  }

  async removeProject(project: string) {
    const owned = this.owned();
    await this.cache.write((db) =>
      db
        .delete(docs)
        .where(and(eq(docs.prefix, project), inJson(docs.path, owned))),
    );
  }

  async reconcile(keep: string[]) {
    const owned = this.owned();
    await this.cache.write((db) =>
      db
        .delete(docs)
        .where(
          and(inJson(docs.path, owned), sql`NOT ${inJson(docs.prefix, keep)}`),
        ),
    );
  }

  async knownHashes(project: string) {
    const owned = this.owned();
    const rows = await this.cache.read((db) =>
      db
        .select({ key: docs.key, hash: docs.hash })
        .from(docs)
        .where(and(eq(docs.prefix, project), inJson(docs.path, owned))),
    );
    return new Map(rows.map((row) => [row.key, row.hash]));
  }

  async search(query: SearchQuery) {
    if (query.limit > MAX_SEARCH_LIMIT)
      throw new DHValidationError(
        `A search returns at most ${MAX_SEARCH_LIMIT} hits; the limit was ${query.limit}`,
      );
    const paths = this.projectPaths();
    return this.cache.read((db) =>
      search(db, {
        text: query.text,
        prefix: query.prefix,
        paths: query.projects.flatMap((project) => paths.get(project) ?? []),
        filters: query.filters,
        limit: query.limit,
        offset: query.offset,
      }),
    );
  }
}
