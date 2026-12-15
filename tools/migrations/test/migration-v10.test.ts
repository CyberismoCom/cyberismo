// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { migration, SCHEMA_VERSION } from '../src/index.js';

describe('migration v10 (report exit codes)', () => {
  it('is registered and is the current schema version', () => {
    expect(migration(10)).toBeTypeOf('function');
    expect(SCHEMA_VERSION).toBe(10);
  });

  it('runs without changing anything', async () => {
    await expect(
      migration(10)!({
        cardRootPath: '/nonexistent/cardRoot',
        cardsConfigPath: '/nonexistent/.cards',
        fromVersion: 9,
        toVersion: 10,
      }),
    ).resolves.toBeUndefined();
  });
});
