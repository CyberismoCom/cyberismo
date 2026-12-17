// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The cache database's own tables, which are migrated and keep their data.
// drizzle-kit reads this file (drizzle.config.ts) to write the migrations
// in tools/data-handler/drizzle/. Each user of the cache database (search,
// renders) declares its own tables beside its own code.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The projects whose rows the cache holds, by real path. */
export const projects = sqliteTable('projects', {
  /** The project's real path: rows survive a moved working directory. */
  path: text('path').primaryKey(),
  /** What hits and filters name; two paths may share one. */
  prefix: text('prefix').notNull(),
});

/** Versions of the parts of the cache that are rebuilt, not migrated. */
export const meta = sqliteTable('meta', {
  name: text('name').primaryKey(),
  version: integer('version').notNull(),
});
