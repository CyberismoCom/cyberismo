// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useCardDiff } from '@/lib/api/changesets';
import { useScope } from '@/lib/hooks/changeset';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import {
  CHANGE_PARAM,
  useChangeStops,
  useHighlightChanges,
} from '@/lib/hooks/trackedChanges';
import { scrollBehavior } from '@/lib/scroll';
import { currentStop } from '@/lib/trackedChanges';
import { trackedCard, type TrackedCard } from './trackedCard';

/**
 * A card of the changeset in the URL as the card view shows it while
 * changes are highlighted; undefined when they are not, or the changeset
 * does not change the card. When the URL names one of its changes, the
 * page scrolls to it.
 */
export function useTrackedCard(cardKey: string): TrackedCard | undefined {
  const { changeSetId } = useScope();
  const { on } = useHighlightChanges();
  const { stops, changes } = useChangeStops();
  const [params] = useSearchParams();
  const asked = params.get(CHANGE_PARAM);
  const change = on
    ? changes?.cards.find((card) => card.key === cardKey)
    : undefined;
  const { data: diff } = useCardDiff(change ? changeSetId : null, change?.key);
  const at = currentStop(stops, asked, { cardKey });
  const current = at >= 0 ? stops[at].id : undefined;
  const { titleOf, fieldLabel } = useChangeLabels();
  const deleted = useMemo(
    () =>
      new Set(
        (changes?.cards ?? [])
          .filter((card) => card.kind === 'deleted')
          .map((card) => card.key),
      ),
    [changes],
  );
  const tracked = useMemo(
    () =>
      change
        ? trackedCard(change, diff, current, { titleOf, fieldLabel }, deleted)
        : undefined,
    [change, diff, current, titleOf, fieldLabel, deleted],
  );

  // The diff shows some changes, so the page scrolls once it is read.
  const ready = !!tracked?.diff;
  useEffect(() => {
    if (!asked || !ready) return;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector(
        `[data-change-stop="${CSS.escape(asked)}"]`,
      );
      target?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [asked, ready]);

  return tracked;
}
