// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What a hit shows: the parts the words matched, the title's highlights
// and the snippet. Worked out from the card's text with the indexer's own
// words and stems (text.ts), so what is marked is what the engine matched.
// Browser-safe: the static site runs it too.
import type {
  CardSearchHit,
  Highlights,
  SearchMatch,
} from '../interfaces/search.js';
import type { ParsedQuery } from './query.js';
import { stem } from './stem.js';
import { tokens } from './text.js';

/** The longest snippet, in UTF-16 units, before its ellipsis. */
export const SNIPPET_LENGTH = 200;
// A sentence starting further before its first match than this is cut to
// start about LEAD_IN before the match.
const FAR = 100;
const LEAD_IN = 40;
// Blocks are joined until the snippet is this long.
const SHORT = 80;

/** A part of a card that the snippet may come from. */
export interface HitPart {
  from: SearchMatch;
  /** What a reader calls the part: Content, a field's display name, ... */
  label: string;
  text: string;
}

/** What buildHit() gives a hit. */
type BuiltHit = Pick<CardSearchHit, 'matched' | 'titleHighlights' | 'snippet'>;

// A query word found in a text, and the stem of that query word.
interface Mark {
  start: number;
  end: number;
  term: string;
}

const sentenceSegmenter = new Intl.Segmenter('en', {
  granularity: 'sentence',
});

// The query words in `text`: a word whose stem equals a query word's stem
// is marked whole; for the last word with prefix, a word that starts with
// the typed letters is marked up to where they end.
function marksIn(query: ParsedQuery, stems: string[], text: string): Mark[] {
  const last = query.words.length - 1;
  const marks: Mark[] = [];
  for (const token of tokens(text)) {
    const wordStem = stem(token.word);
    query.words.forEach((typed, term) => {
      if (wordStem === stems[term])
        marks.push({ start: token.start, end: token.end, term: stems[term] });
      else if (query.prefix && term === last && token.word.startsWith(typed))
        marks.push({
          start: token.start,
          end: Math.min(token.start + typed.length, token.end),
          term: stems[term],
        });
    });
  }
  return marks;
}

// Ranges in order, touching and overlapping ones merged.
function merged(marks: Mark[]): Highlights {
  const out: Highlights = [];
  for (const { start, end } of [...marks].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

const sentencesOf = (text: string): [number, number][] =>
  [...sentenceSegmenter.segment(text)].map(({ index, segment }) => [
    index,
    index + segment.length,
  ]);

/**
 * The parts the words matched, the title's highlights and the snippet, by
 * the search contract's rules. A search without words matches no part and
 * has no snippet.
 * @param parts in the snippet rule's order: fields in the card type's
 *   order, content, links, rendered.
 */
export function buildHit(
  query: ParsedQuery,
  key: string,
  title: string,
  parts: HitPart[],
): BuiltHit {
  if (query.words.length === 0) return { matched: [], titleHighlights: [] };
  const stems = query.words.map(stem);
  const matched: SearchMatch[] = [];
  if (query.words.includes(key.toLowerCase())) matched.push('key');
  const titleHighlights = merged(marksIn(query, stems, title));
  if (titleHighlights.length > 0) matched.push('title');
  let snippet: BuiltHit['snippet'];
  for (const part of parts) {
    const marks = marksIn(query, stems, part.text);
    if (marks.length === 0) continue;
    matched.push(part.from);
    snippet ??= {
      from: part.from,
      label: part.label,
      ...excerpt(part.text, marks),
    };
  }
  // Only the key or the title matched: the content's first sentence.
  const content = parts.find((part) => part.from === 'content');
  if (!snippet && content) {
    const first = sentencesOf(content.text).find(([start, end]) =>
      content.text.slice(start, end).trim(),
    );
    if (first)
      snippet = {
        from: 'content',
        label: content.label,
        ...clip(content.text.slice(...first), 0, false, []),
      };
  }
  return { matched, titleHighlights, ...(snippet && { snippet }) };
}

// The excerpt of a matched part: the sentence with the most distinct query
// words (words with one stem count once), the earliest on ties.
function excerpt(text: string, marks: Mark[]) {
  let best: { start: number; first: number; terms: number } | undefined;
  for (const [start, end] of sentencesOf(text)) {
    const inside = marks.filter(
      (mark) => mark.start >= start && mark.start < end,
    );
    if (inside.length === 0) continue;
    const terms = new Set(inside.map((mark) => mark.term)).size;
    if (!best || terms > best.terms)
      best = {
        start,
        first: inside.reduce((min, mark) => Math.min(min, mark.start), end),
        terms,
      };
  }
  const { start, first } = best!;
  const ranges = merged(marks);
  // A long sentence would push the match out of sight: start nearer it.
  if (first - start > FAR) {
    const near = tokens(text).find(
      (token) => token.start >= first - LEAD_IN && token.start > start,
    );
    if (near) return clip(text, near.start, true, ranges);
  }
  return clip(text, start, false, ranges);
}

/**
 * Up to SNIPPET_LENGTH characters of `text` from `start`, cut on a word
 * boundary; short blocks (lines) are joined with a dash, and each cut is
 * marked with an ellipsis. `ranges` are moved into the snippet.
 */
function clip(
  text: string,
  start: number,
  cutBefore: boolean,
  ranges: Highlights,
): { text: string; highlights: Highlights } {
  let out = cutBefore ? '… ' : '';
  const highlights: Highlights = [];
  let blocks = 0;
  for (let from = start; from < text.length && out.length < SHORT;) {
    let end = text.indexOf('\n', from);
    if (end < 0) end = text.length;
    const line = text.slice(from, end);
    const block = line.trim();
    if (block) {
      if (blocks++ > 0) out += ' — ';
      // The block's characters move from `at` in the text to out.length.
      const at = from + line.length - line.trimStart().length;
      const shift = out.length - at;
      for (const [a, b] of ranges)
        if (a < at + block.length && b > at)
          highlights.push([
            Math.max(a, at) + shift,
            Math.min(b, at + block.length) + shift,
          ]);
      out += block;
    }
    from = end + 1;
  }
  if (out.length <= SNIPPET_LENGTH) return { text: out, highlights };
  // On a word boundary, unless that would drop the first match.
  const space = out.lastIndexOf(' ', SNIPPET_LENGTH);
  const keepsMatch = !highlights.length || highlights[0][0] < space;
  const cut = out
    .slice(0, space > 0 && keepsMatch ? space : SNIPPET_LENGTH)
    .trimEnd();
  return {
    text: `${cut} …`,
    highlights: highlights
      .filter(([a]) => a < cut.length)
      .map(([a, b]) => [a, Math.min(b, cut.length)]),
  };
}
