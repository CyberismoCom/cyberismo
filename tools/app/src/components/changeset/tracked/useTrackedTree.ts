// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo } from 'react';
import type { QueryResult } from '@cyberismo/model';
import {
  useChangeStops,
  useHighlightChanges,
} from '@/lib/hooks/trackedChanges';
import { branchCounts, withDeletedCards } from '@/lib/trackedChanges';
import type { TreeMarks } from './treeMarksContext';

type TreeNode = QueryResult<'tree'>;

/**
 * The card tree of the project view, with the cards that the changeset
 * deletes back in it and the marks of the changes, while they are
 * highlighted; the tree as it is otherwise.
 */
export function useTrackedTree(tree: TreeNode[] | undefined) {
  const { on } = useHighlightChanges();
  const { changes } = useChangeStops();
  return useMemo(() => {
    if (!on || !changes || !tree) return { tree, marks: null };
    const kinds = new Map(
      changes.cards.map((card) => [card.key, card.kind] as const),
    );
    const full = withDeletedCards(tree, changes);
    return {
      tree: full,
      marks: { kinds, counts: branchCounts(full, new Set(kinds.keys())) },
    };
  }, [on, changes, tree]) as {
    tree: TreeNode[] | undefined;
    marks: TreeMarks | null;
  };
}
