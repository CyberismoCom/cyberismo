// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  MAX_SEARCH_TERMS,
  MAX_SEARCH_TEXT,
} from '@cyberismo/model/search/request';
import { words } from '@cyberismo/model/search/text';

export { MAX_SEARCH_TERMS, MAX_SEARCH_TEXT };

/** Whether the search takes these words: not too long, nor too many. */
export const wordsFit = (text: string) =>
  text.length <= MAX_SEARCH_TEXT && words(text).length <= MAX_SEARCH_TERMS;
