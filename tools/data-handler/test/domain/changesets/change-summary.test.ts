// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { changeSummary } from '../../../src/domain/changesets/change-summary.js';
import type { ChangedFile } from '../../../src/infra/git/git-history.js';

const none = { updated: [], removed: [], resources: [], settings: false };

describe('changeSummary', () => {
  it.each<[string, ChangedFile[], Partial<ReturnType<typeof changeSummary>>]>([
    [
      'an edited card',
      [{ status: 'M', path: 'cardRoot/p_1/index.adoc' }],
      { updated: ['p_1'] },
    ],
    [
      'a card added under another, which does not change',
      [
        { status: 'A', path: 'cardRoot/p_1/c/p_2/index.json' },
        { status: 'A', path: 'cardRoot/p_1/c/p_2/index.adoc' },
      ],
      { updated: ['p_2'] },
    ],
    [
      'a removed card and its child',
      [
        { status: 'D', path: 'cardRoot/p_1/index.json' },
        { status: 'D', path: 'cardRoot/p_1/index.adoc' },
        { status: 'D', path: 'cardRoot/p_1/a/image.png' },
        { status: 'D', path: 'cardRoot/p_1/c/p_2/index.json' },
      ],
      { removed: ['p_1', 'p_2'] },
    ],
    [
      'a moved card',
      [
        {
          status: 'R',
          from: 'cardRoot/p_1/index.json',
          path: 'cardRoot/p_3/c/p_1/index.json',
          similarity: 98,
        },
        { status: 'D', path: 'cardRoot/p_1/index.adoc' },
        { status: 'A', path: 'cardRoot/p_3/c/p_1/index.adoc' },
      ],
      { updated: ['p_1'] },
    ],
    [
      'a removed card whose metadata git pairs with a new card',
      [
        {
          status: 'R',
          from: 'cardRoot/p_1/index.json',
          path: 'cardRoot/p_2/index.json',
          similarity: 90,
        },
      ],
      { updated: ['p_2'], removed: ['p_1'] },
    ],
    [
      'an attachment and nothing else',
      [{ status: 'A', path: 'cardRoot/p_1/a/index.json' }],
      { updated: ['p_1'] },
    ],
    [
      "resources, a template's card and the settings",
      [
        { status: 'M', path: '.cards/local/cardTypes/page.json' },
        {
          status: 'M',
          path: '.cards/local/calculations/rules/calculation.lp',
        },
        {
          status: 'A',
          path: '.cards/local/templates/single/c/p_9/index.json',
        },
        { status: 'M', path: '.cards/local/cardsConfig.json' },
      ],
      {
        resources: [
          'p/calculations/rules',
          'p/cardTypes/page',
          'p/templates/single',
        ],
        settings: true,
      },
    ],
  ])('sums up %s', (_name, files, expected) => {
    expect(changeSummary(files, 'p')).toEqual({ ...none, ...expected });
  });
});
