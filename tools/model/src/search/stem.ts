// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The stems the index and the highlighter compare, kept apart from text.ts
// so that code needing only words does not load the stemmer.
import snowball from 'snowball-stemmers';

import { words } from './text.js';

const stemmer = snowball.newStemmer('english');

/** The Snowball English stem of a lower-case word. Stop words are kept. */
export function stem(word: string): string {
  return stemmer.stem(word);
}

/** The stems of the words of `text`. */
export function stems(text: string): string[] {
  return words(text).map(stem);
}
