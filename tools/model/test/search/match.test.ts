// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  buildHit,
  SNIPPET_LENGTH,
  type HitPart,
} from '../../src/search/match.js';
import { parseQuery } from '../../src/search/query.js';
import { tokens } from '../../src/search/text.js';

const content = (text: string): HitPart => ({
  from: 'content',
  label: 'Content',
  text,
});
const links = (text: string): HitPart => ({
  from: 'links',
  label: 'Links',
  text,
});
const rendered = (text: string): HitPart => ({
  from: 'rendered',
  label: 'On the page',
  text,
});
const field = (name: string, label: string, text: string): HitPart => ({
  from: { field: name },
  label,
  text,
});

const hit = (
  query: string,
  parts: HitPart[],
  { title = '', key = 'docs_1', prefix = false } = {},
) => buildHit(parseQuery(query, prefix), key, title, parts);

// The highlighted text of a snippet or title.
const marked = (text: string, ranges: [number, number][]) =>
  ranges.map(([start, end]) => text.slice(start, end));

describe('tokens', () => {
  it('gives the words of a text with their offsets', () => {
    const text = 'Risk: CI/CD for docs_26.';
    expect(
      tokens(text).map(({ word, start, end }) => [
        word,
        text.slice(start, end),
      ]),
    ).toEqual([
      ['risk', 'Risk'],
      ['ci', 'CI'],
      ['cd', 'CD'],
      ['for', 'for'],
      ['docs_26', 'docs_26'],
    ]);
  });
});

describe('buildHit', () => {
  it('matches nothing and has no snippet for a search without words', () => {
    expect(hit('', [content('Some text.')], { title: 'Title' })).toEqual({
      matched: [],
      titleHighlights: [],
    });
  });

  it('lists every part the words matched', () => {
    const built = hit(
      'docs_1 risk',
      [
        field('base/fieldTypes/owner', 'Owner', 'Risk owner'),
        content('A risk.'),
        links('relates to docs_2'),
        rendered('Risk table'),
      ],
      { title: 'Risk register' },
    );
    expect(built.matched).toEqual([
      'key',
      'title',
      { field: 'base/fieldTypes/owner' },
      'content',
      'rendered',
    ]);
  });

  it('marks a stem whole, and a prefix only as far as it was typed', () => {
    const title = 'Policies and policing';
    expect(marked(title, hit('policy', [], { title }).titleHighlights)).toEqual(
      ['Policies'],
    );
    const prefixed = hit('pol', [], { title, prefix: true });
    expect(marked(title, prefixed.titleHighlights)).toEqual(['Pol', 'pol']);
    // Without prefix the last word matches whole only.
    expect(hit('pol', [], { title }).titleHighlights).toEqual([]);
  });

  it('merges touching ranges', () => {
    expect(hit('risk risks', [], { title: 'Risk' }).titleHighlights).toEqual([
      [0, 4],
    ]);
  });

  it('takes the snippet from the first matched field, then content, links, rendered', () => {
    const parts = [
      field('f/fieldTypes/a', 'First', 'no match here'),
      field('f/fieldTypes/b', 'Second', 'The audit is due.'),
      content('An audit happened.'),
      links('relates to audit_1'),
      rendered('Audit report'),
    ];
    expect(hit('audit', parts).snippet).toMatchObject({
      from: { field: 'f/fieldTypes/b' },
      label: 'Second',
      text: 'The audit is due.',
    });
    expect(hit('audit', parts.slice(2)).snippet).toMatchObject({
      from: 'content',
      label: 'Content',
    });
    expect(hit('relates', parts.slice(3)).snippet).toMatchObject({
      from: 'links',
      label: 'Links',
      text: 'relates to audit_1',
    });
    expect(hit('report', parts.slice(4)).snippet).toMatchObject({
      from: 'rendered',
      label: 'On the page',
    });
  });

  it('gives the first sentence of the content, unmarked, when only the key or title matched', () => {
    const built = hit(
      'docs_1',
      [content('\nFirst sentence here. Second one.'), links('docs_9')],
      { title: 'Something' },
    );
    expect(built.matched).toEqual(['key']);
    expect(built.snippet).toEqual({
      from: 'content',
      label: 'Content',
      text: 'First sentence here.',
      highlights: [],
    });
  });

  it('picks the sentence with the most distinct query words, the earliest on ties', () => {
    const text =
      'A risk is listed. A risk register lists every risk. The register is kept.';
    const built = hit('risk register', [content(text)]);
    expect(built.snippet!.text.startsWith('A risk register lists')).toBe(true);
    expect(marked(built.snippet!.text, built.snippet!.highlights)).toEqual([
      'risk',
      'register',
      'risk',
      'register',
    ]);
    const tie = hit('risk', [content(text)]);
    expect(tie.snippet!.text.startsWith('A risk is listed.')).toBe(true);
  });

  it('cuts a long sentence to start near the match, and ends on a word', () => {
    const before = 'word '.repeat(40);
    const after = ' tail'.repeat(60);
    const text = `${before}needle${after}.`;
    const { snippet } = hit('needle', [content(text)]);
    expect(snippet!.text.startsWith('… ')).toBe(true);
    expect(snippet!.text.endsWith(' …')).toBe(true);
    expect(snippet!.text.length).toBeLessThanOrEqual(SNIPPET_LENGTH + 2);
    expect(marked(snippet!.text, snippet!.highlights)).toEqual(['needle']);
    const at = snippet!.text.indexOf('needle');
    expect(at).toBeGreaterThan(30);
    expect(at).toBeLessThan(50);
  });

  it('joins short blocks with a dash and keeps the marks on their words', () => {
    const { snippet } = hit('scope', [content('Scope\nIn scope: servers.')]);
    expect(snippet!.text).toBe('Scope — In scope: servers.');
    expect(marked(snippet!.text, snippet!.highlights)).toEqual([
      'Scope',
      'scope',
    ]);
  });

  it('drops the marks after the cut', () => {
    const text = `needle ${'word '.repeat(60)}needle.`;
    const { snippet } = hit('needle', [content(text)]);
    expect(snippet!.text.endsWith(' …')).toBe(true);
    expect(snippet!.highlights).toEqual([[0, 6]]);
  });

  it('cuts inside a word rather than drop the first match', () => {
    const text = `${'word '.repeat(10)}abc${'x'.repeat(300)}`;
    const { snippet } = hit('abc', [content(text)], { prefix: true });
    expect(snippet!.text).toHaveLength(SNIPPET_LENGTH + 2);
    expect(marked(snippet!.text, snippet!.highlights)).toEqual(['abc']);
  });
});
