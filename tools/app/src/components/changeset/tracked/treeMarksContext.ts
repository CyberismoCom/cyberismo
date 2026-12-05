// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext, useContext } from 'react';
import type { CardChange } from '@cyberismo/model';

/** What the tree marks while changes are highlighted. */
export interface TreeMarks {
  /** How the changeset changes each changed card. */
  kinds: Map<string, CardChange['kind']>;
  /** How many cards below each card the changeset changes. */
  counts: Map<string, number>;
}

export const TreeMarksContext = createContext<TreeMarks | null>(null);

/** The marks of one card in the tree, while changes are highlighted. */
export function useTreeMarkOf(cardKey: string) {
  const marks = useContext(TreeMarksContext);
  return { kind: marks?.kinds.get(cardKey), count: marks?.counts.get(cardKey) };
}
