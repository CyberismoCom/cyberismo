// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openCacheDb } from '../../src/infra/cache-db.js';
import { sqliteSearchBackend } from '../../src/infra/search/sqlite-backend.js';
import { backendCases, directoryCases } from './contract.js';

backendCases('sqlite', async () =>
  sqliteSearchBackend(await openCacheDb({ memory: true })),
);

directoryCases('sqlite', async () =>
  sqliteSearchBackend(await openCacheDb({ memory: true })),
);
