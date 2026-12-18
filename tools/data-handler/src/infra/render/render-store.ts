// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Where search keeps what the background pass made of each card. In OSS it
// is a table in the directory's cache database; it is not kept in the
// project's .cards folder, which autocommit stages.
import { and, eq, inArray } from 'drizzle-orm';
import type { MetadataContent } from '@cyberismo/model';
import { renders } from '@cyberismo/model/search/sqlite-sql';

import type { CacheDatabase } from '../cache-db.js';

/** An outgoing link the logic program calculates. */
export interface CalculatedLink {
  linkType: string;
  cardKey: string;
  linkDescription?: string;
}

/** What the background pass made of one card. */
export interface StoredRender {
  /** The text its macros put on the page; empty for a card without macros. */
  rendered: string;
  /** Its calculated field values, by field name. */
  fields: Record<string, MetadataContent>;
  /** Its outgoing calculated links. */
  links: CalculatedLink[];
  /** The hash of the project's files when the render started. */
  projectHash: string;
  /** The version of the renderer that made it. */
  renderer: number;
  /** When it was made, in milliseconds since the epoch. */
  renderedAt: number;
}

/**
 * The stored renders of one project's cards. A cache: losing one only
 * costs rendering the card again.
 */
export interface RenderStore {
  get(key: string): Promise<StoredRender | undefined>;
  /** Every stored render of the project, by card key. */
  all(): Promise<Map<string, StoredRender>>;
  put(key: string, render: StoredRender): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** Removes every stored render of the project. */
  clear(): Promise<void>;
}

/** The render store of the project at `path` with `prefix`. */
export type RenderStoreFactory = (project: {
  path: string;
  prefix: string;
}) => RenderStore;

type Row = typeof renders.$inferSelect;

const fromRow = (row: Row): StoredRender => {
  const { fields, links } = JSON.parse(row.calculated) as Pick<
    StoredRender,
    'fields' | 'links'
  >;
  return {
    rendered: row.rendered,
    fields,
    links,
    projectHash: row.projectHash,
    renderer: row.renderer,
    renderedAt: row.renderedAt,
  };
};

/**
 * The render stores in `cache`'s renders table, by project prefix: each
 * directory has its own cache file, and prefixes are unique in it.
 */
export function sqliteRenderStores(cache: CacheDatabase): RenderStoreFactory {
  return ({ prefix }) => {
    const ofProject = eq(renders.prefix, prefix);
    return {
      get: (key) =>
        cache.read(async (db) => {
          const [row] = await db
            .select()
            .from(renders)
            .where(and(ofProject, eq(renders.key, key)));
          return row ? fromRow(row) : undefined;
        }),
      all: () =>
        cache.read(async (db) => {
          const rows = await db.select().from(renders).where(ofProject);
          return new Map(rows.map((row) => [row.key, fromRow(row)]));
        }),
      put: (key, render) =>
        cache.write(async (db) => {
          const row = {
            rendered: render.rendered,
            calculated: JSON.stringify({
              fields: render.fields,
              links: render.links,
            }),
            projectHash: render.projectHash,
            renderer: render.renderer,
            renderedAt: render.renderedAt,
          };
          await db
            .insert(renders)
            .values({ prefix, key, ...row })
            .onConflictDoUpdate({
              target: [renders.prefix, renders.key],
              set: row,
            });
        }),
      remove: async (keys) => {
        if (keys.length === 0) return;
        await cache.write(async (db) => {
          await db
            .delete(renders)
            .where(and(ofProject, inArray(renders.key, keys)));
        });
      },
      clear: () =>
        cache.write(async (db) => {
          await db.delete(renders).where(ofProject);
        }),
    };
  };
}
