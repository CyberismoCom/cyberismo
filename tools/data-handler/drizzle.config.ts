// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The cache database's tables, for `pnpm db:generate`, which writes their
// SQL into src/infra/cache-db/schema.gen.ts. Never use drizzle-kit push,
// pull or migrations: a changed schema gets a new cache file.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: [
    './src/infra/cache-db/schema.ts',
    '../model/src/search/sqlite-tables.ts',
  ],
});
