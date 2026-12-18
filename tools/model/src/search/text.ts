// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The one rule that makes words, for the indexer, the query and the
// highlighter; their stems are in stem.ts, so the stemmer loads only where
// it is used. The tokens equal what SQLite FTS5's unicode61 tokenizer
// (remove_diacritics 0, tokenchars '_') sees in the indexed text, so the
// database never splits a word differently from this code.
const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });
// Letters, digits, private-use characters and '_': 'docs_26' stays one
// token, 'CI/CD' gives two.
const RUN = /[\p{L}\p{N}\p{Co}_]+/gu;

/** A word of a text, with where it is: [start, end) in UTF-16 units. */
export interface Token {
  /** The word, lower-cased. */
  word: string;
  start: number;
  end: number;
}

/**
 * The words of `text` with their offsets in it. The text is not
 * normalised, so the offsets stay its own: give it text in NFC, as the
 * indexer stores it.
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
