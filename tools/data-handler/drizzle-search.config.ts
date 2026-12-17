// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search tables, which are dropped and recreated, not migrated: a change
// to them needs a new search version (SEARCH_VERSION in
// src/infra/search/sqlite-backend.ts). The FTS5 table is hand-written SQL in
// a file from `drizzle-kit generate --custom --config drizzle-search.config.ts`.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: '../model/src/search/sqlite-tables.ts',
  out: './drizzle/search',
});
