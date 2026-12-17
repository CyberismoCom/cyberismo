// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { words } from './text.js';

/** The shortest last word that also matches as a prefix. */
export const MIN_PREFIX = 2;

/** What the user's text asks for: every word must match. */
export interface ParsedQuery {
  /** The words, lower-case and unstemmed. */
  words: string[];
  /** The last word also matches as a prefix. */
  prefix: boolean;
}

/**
 * Parses the user's text. Quotes, '-' and 'OR' are plain text: they give
 * words, or nothing, by the tokenizer's rule.
 * @param prefix the last word also matches as a prefix, when it has at
 *   least MIN_PREFIX characters
 */
export function parseQuery(text: string, prefix = false): ParsedQuery {
  const all = words(text);
  const last = all.at(-1);
  return {
    words: all,
    prefix: prefix && last !== undefined && [...last].length >= MIN_PREFIX,
  };
}
