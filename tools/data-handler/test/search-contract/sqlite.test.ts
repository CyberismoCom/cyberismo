// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openCacheDb } from '../../src/infra/cache-db.js';
import { sqliteRenderStores } from '../../src/infra/render/render-store.js';
import { sqliteSearchBackend } from '../../src/infra/search/sqlite-backend.js';
import { backendCases, directoryCases } from './contract.js';

backendCases('sqlite', async () =>
  sqliteSearchBackend(await openCacheDb({ memory: true })),
);

directoryCases(
  'sqlite',
  async () => sqliteSearchBackend(await openCacheDb({ memory: true })),
  async () => sqliteRenderStores(await openCacheDb({ memory: true })),
);
