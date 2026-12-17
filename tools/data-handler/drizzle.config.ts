// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The cache database's own tables. After changing src/infra/cache-db/schema.ts,
// run `pnpm db:generate`. Never use drizzle-kit push or pull.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/infra/cache-db/schema.ts',
  out: './drizzle',
});
