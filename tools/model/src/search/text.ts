// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The one rule that makes words, for the indexer, the query and the
// highlighter. The tokens equal what SQLite FTS5's unicode61 tokenizer
// (remove_diacritics 0, tokenchars '_') sees in the indexed text, so the
// database never splits a word differently from this code.
import snowball from 'snowball-stemmers';

const wordSegmenter = new Intl.Segmenter('en', { granularity: 'word' });
// Letters, digits, private-use characters and '_': 'docs_26' stays one
// token, 'CI/CD' gives two.
const RUN = /[\p{L}\p{N}\p{Co}_]+/gu;
const stemmer = snowball.newStemmer('english');

/** The words of `text`, normalised to NFC and lower-cased. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const segment of wordSegmenter.segment(text.normalize('NFC'))) {
    if (!segment.isWordLike) continue;
    for (const [run] of segment.segment.matchAll(RUN))
      out.push(run.toLowerCase());
  }
  return out;
}

/** The Snowball English stem of a lower-case word. Stop words are kept. */
export function stem(word: string): string {
  return stemmer.stem(word);
}

/** The stems of the words of `text`. */
export function stems(text: string): string[] {
  return words(text).map(stem);
}
