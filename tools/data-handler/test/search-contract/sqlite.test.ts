// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openCacheDb } from '../../src/infra/cache-db.js';
import { sqliteSearchBackend } from '../../src/infra/search/sqlite-backend.js';
import { backendCases } from './contract.js';
import { PROJECTS } from './fixtures.js';

backendCases('sqlite', async () =>
  sqliteSearchBackend(
    await openCacheDb({ location: ':memory:' }),
    () => new Map(PROJECTS.map((prefix) => [prefix, `/projects/${prefix}`])),
  ),
);
