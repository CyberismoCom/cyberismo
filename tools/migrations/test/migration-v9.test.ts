// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { migration } from '../src/index.js';

describe('migration v9 (button variant)', () => {
  it('is registered', () => {
    expect(migration(9)).toBeTypeOf('function');
  });

  it('runs without changing anything', async () => {
    await expect(
      migration(9)!({
        cardRootPath: '/nonexistent/cardRoot',
        cardsConfigPath: '/nonexistent/.cards',
        fromVersion: 8,
        toVersion: 9,
      }),
    ).resolves.toBeUndefined();
  });
});
