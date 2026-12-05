// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { CardChange } from '@cyberismo/model';
import {
  markCardReviewed,
  useChangeList,
  useChangeSet,
} from '../api/changesets';
import { isConflict, revalidateChangeSetSummary } from '../swr';
import { addNotification } from '../slices/notifications';
import { useTree } from '../api/tree';
import { cardKeyOfPage, pageOfPath } from '../changesetScope';
import { changeStops, currentStop, type ChangeStop } from '../trackedChanges';
import {
  changeReviewKey,
  highlightSet,
  panelSet,
} from '../slices/changeReview';
import { useAppDispatch, useAppSelector } from './redux';
import { useScope } from './changeset';
import { useChangeLabels } from './changeLabels';

/** The search parameter that names the change the user is at. */
export const CHANGE_PARAM = 'change';

/**
 * Whether the project view of the open changeset in the URL highlights its
 * changes and shows the panel of all of them, with the means to change
 * both. Off, and nothing to change, outside an open changeset.
 */
export function useHighlightChanges() {
  const dispatch = useAppDispatch();
  const { projectPrefix, changeSetId } = useScope();
  const { data: changeSet } = useChangeSet(changeSetId);
  const target =
    projectPrefix && changeSetId && changeSet?.status === 'active'
      ? { projectPrefix, changeSetId }
      : undefined;
  const key = target ? changeReviewKey(target) : undefined;
  const on = useAppSelector(
    (state) => !!key && !!state.changeReview.highlight[key],
  );
  const panelOpen = useAppSelector(
    (state) => !!key && !!state.changeReview.panelOpen[key],
  );
  const setOn = useCallback(
    (value: boolean) => {
      if (target) dispatch(highlightSet({ ...target, on: value }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dispatch, key],
  );
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (target) dispatch(panelSet({ ...target, open }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dispatch, key],
  );
  return {
    available: !!target,
    on: !!target && on,
    // The panel shows the changes as the card does: only while they are
    // highlighted.
    panelOpen: !!target && on && panelOpen,
    setOn,
    setPanelOpen,
  };
}

/**
 * The changes of the open changeset in the URL, one at a time, in the
 * order that "Next change" visits them; empty while they load and outside
 * a changeset.
 */
export function useChangeStops(): {
  stops: ChangeStop[];
  changes: ReturnType<typeof useChangeList>['data'];
} {
  const { projectPrefix, changeSetId } = useScope();
  const { data: changeSet } = useChangeSet(changeSetId);
  const { data: changes } = useChangeList(
    changeSet?.status === 'active' ? changeSetId : null,
  );
  const { tree } = useTree(undefined, projectPrefix, changeSetId);
  const stops = useMemo(
    () => (changes ? changeStops(changes, tree ?? undefined) : []),
    [changes, tree],
  );
  return { stops, changes };
}

/** What a change is called in the bar and in the panel of all changes. */
export function useStopLabel() {
  const { t } = useTranslation();
  const { titleOf, fieldLabel } = useChangeLabels();
  return useCallback(
    (stop: ChangeStop): string => {
      if (stop.type === 'settings') return t('changeset.tracked.stop.settings');
      if (stop.type === 'resource') {
        return stop.change.name ?? stop.change.path;
      }
      const { part, card } = stop;
      switch (part.kind) {
        case 'card':
          return t(`changeset.tracked.stop.card.${card.kind}`);
        case 'moved':
          return t('changeset.tracked.stop.moved');
        case 'field':
          return fieldLabel(part.name);
        case 'link':
          return t(`changeset.tracked.stop.link.${part.change}`, {
            title: titleOf(part.link.cardKey),
          });
        case 'attachment':
          return t(`changeset.tracked.stop.attachment.${part.change}`, {
            name: part.name,
          });
        case 'content':
          return t('changeset.tracked.stop.content');
      }
    },
    [t, titleOf, fieldLabel],
  );
}

/**
 * Goes to a change: to its card or its configuration page, with the
 * change named in the URL so that the page scrolls to it.
 */
export function useGoToStop() {
  const navigate = useNavigate();
  const { basePath } = useScope();
  return useCallback(
    (stop: ChangeStop) => {
      const page =
        stop.type === 'card'
          ? `/cards/${stop.card.key}`
          : stop.type === 'resource' && stop.change.name
            ? `/configuration/${stop.change.name}`
            : '/configuration/general';
      navigate(
        `${basePath}${page}?${CHANGE_PARAM}=${encodeURIComponent(stop.id)}`,
      );
    },
    [navigate, basePath],
  );
}

/**
 * Marks a changed card reviewed, as the user saw it, or takes the mark
 * back. When the card changed after it was shown, the change list is read
 * again and the user is told.
 */
export function useToggleReviewed() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const { projectPrefix, changeSetId } = useScope();
  const [marking, setMarking] = useState(false);
  const toggle = useCallback(
    async (change: CardChange) => {
      if (!projectPrefix || !changeSetId || marking) return;
      setMarking(true);
      try {
        await markCardReviewed(
          changeSetId,
          change.key,
          change.review === 'reviewed'
            ? { reviewed: false }
            : { reviewed: true, fingerprint: change.fingerprint },
        );
      } catch (error) {
        if (isConflict(error)) {
          // The card changed after it was shown: show it as it is now.
          void revalidateChangeSetSummary(projectPrefix, changeSetId);
          dispatch(
            addNotification({
              message: t('changeset.reviewPage.markStale'),
              type: 'warning',
            }),
          );
        } else {
          dispatch(
            addNotification({
              message: t('changeset.reviewPage.markFailed', {
                error: error instanceof Error ? error.message : String(error),
              }),
              type: 'error',
            }),
          );
        }
      } finally {
        setMarking(false);
      }
    },
    [projectPrefix, changeSetId, marking, dispatch, t],
  );
  return { toggle, marking };
}

/**
 * Where the user is among the changes: the change that the URL names, if
 * the page shows it, else the first change of the page's card or
 * resource; -1 on a page with no change.
 */
export function useStopPosition() {
  const { stops, changes } = useChangeStops();
  const { pathname, search } = useLocation();
  const asked = new URLSearchParams(search).get(CHANGE_PARAM);
  const page = pageOfPath(pathname);
  const configuration = page.match(/^\/configuration\/(.+)$/)?.[1];
  const index = currentStop(stops, asked, {
    cardKey: cardKeyOfPage(page),
    settings: configuration === 'general',
    resource: configuration,
  });
  return { stops, changes, index };
}
