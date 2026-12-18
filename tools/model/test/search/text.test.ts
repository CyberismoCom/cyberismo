// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { stem, stems } from '../../src/search/stem.js';
import { words } from '../../src/search/text.js';

describe('search text', () => {
  it('makes lower-case words of runs of letters, digits and _', () => {
    expect(words('Risk register: CI/CD for docs_26, v2.0 and e-mail!')).toEqual(
      [
        'risk',
        'register',
        'ci',
        'cd',
        'for',
        'docs_26',
        'v2',
        '0',
        'and',
        'e',
        'mail',
      ],
    );
  });

  it('keeps letters of every script and leaves diacritics on', () => {
    expect(words('Café Ünïcödé Ελληνικά кириллица')).toEqual([
      'café',
      'ünïcödé',
      'ελληνικά',
      'кириллица',
    ]);
  });

  it('normalises to NFC, so composed and decomposed letters are one word', () => {
    expect(words('Café')).toEqual(words('Café'));
    expect(words('Café')).toEqual(['café']);
  });

  it('stems with Snowball English and keeps stop words', () => {
    expect(stems('The policies were running')).toEqual([
      'the',
      'polici',
      'were',
      'run',
    ]);
    expect(stem('policy')).toBe(stem('policies'));
    expect(stem('docs_26')).toBe('docs_26');
  });
});
