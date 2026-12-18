// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The search's limits on the words, checked before a search is sent. The
// numbers are MAX_SEARCH_TEXT and MAX_SEARCH_TERMS of
// @cyberismo/model/search/request, and the words follow `words` of its
// search/text; neither is imported, as that module brings the server's
// word stemmer into the app.

/** The most characters a search takes. */
export const MAX_SEARCH_TEXT = 500;
/** The most words a search takes. */
export const MAX_SEARCH_TERMS = 32;

const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
// Letters, digits, private-use characters and '_', as the search splits them.
const RUN = /[\p{L}\p{N}\p{Co}_]+/gu;

/** How many words the search sees in `text`. */
function countWords(text: string) {
  let count = 0;
  for (const segment of segmenter.segment(text.normalize('NFC')))
    if (segment.isWordLike) count += [...segment.segment.matchAll(RUN)].length;
  return count;
}

/** Whether the search takes these words: not too long, nor too many. */
export const wordsFit = (text: string) =>
  text.length <= MAX_SEARCH_TEXT && countWords(text) <= MAX_SEARCH_TERMS;
