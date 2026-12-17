// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The one rule that makes words, for the indexer, the query and the
// highlighter. The tokens equal what SQLite FTS5's unicode61 tokenizer
// (remove_diacritics 0, tokenchars '_') sees in the indexed text, so the
// database never splits a word differently from this code.
import snowball from 'snowball-stemmers';

/** A word of a text: lower-case, with its place in the text. */
export interface Token {
  word: string;
  /** [start, end) in UTF-16 units of the text given. */
  start: number;
  end: number;
}

const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });
const sentenceSegmenter = new Intl.Segmenter('en', {
  granularity: 'sentence',
});
// Letters, digits, private-use characters and '_': 'docs_26' stays one
// token, 'CI/CD' gives two.
const RUN = /[\p{L}\p{N}\p{Co}_]+/gu;
const stemmer = snowball.newStemmer('english');
const STEM_CACHE_SIZE = 100_000;
const stemCache = new Map<string, string>();

/**
 * The words of `text`, with offsets into it. Give NFC text: offsets are
 * into the text as given, and stored text is normalised when its document
 * is built.
 */
export function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const segment of wordSegmenter.segment(text)) {
    if (!segment.isWordLike) continue;
    for (const run of segment.segment.matchAll(RUN)) {
      const start = segment.index + run.index;
      out.push({
        word: run[0].toLowerCase(),
        start,
        end: start + run[0].length,
      });
    }
  }
  return out;
}

/** The words of `text`, normalised to NFC and lower-cased. */
export function words(text: string): string[] {
  return tokens(text.normalize('NFC')).map((token) => token.word);
}

/** The Snowball English stem of a lower-case word. Stop words are kept. */
export function stem(word: string): string {
  let stemmed = stemCache.get(word);
  if (stemmed === undefined) {
    stemmed = stemmer.stem(word);
    if (stemCache.size < STEM_CACHE_SIZE) stemCache.set(word, stemmed);
  }
  return stemmed;
}

/** The stems of the words of `text`. */
export function stems(text: string): string[] {
  return words(text).map(stem);
}

/** The sentences of `text`, as [start, end) in UTF-16 units. */
export function sentences(text: string): [number, number][] {
  return [...sentenceSegmenter.segment(text)].map((segment) => [
    segment.index,
    segment.index + segment.segment.length,
  ]);
}
