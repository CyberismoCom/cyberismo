// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  sentences,
  stem,
  stems,
  tokens,
  words,
} from '../../src/search/text.js';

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

  it('gives offsets into the text as given', () => {
    const text = 'Hello, World_1 (again)';
    expect(tokens(text)).toEqual([
      { word: 'hello', start: 0, end: 5 },
      { word: 'world_1', start: 7, end: 14 },
      { word: 'again', start: 16, end: 21 },
    ]);
    for (const token of tokens(text))
      expect(text.slice(token.start, token.end).toLowerCase()).toBe(token.word);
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

  it('splits sentences with their offsets', () => {
    const text = 'First one. Second one? Third';
    expect(
      sentences(text).map(([start, end]) => text.slice(start, end)),
    ).toEqual(['First one. ', 'Second one? ', 'Third']);
  });
});
