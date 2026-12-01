// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useContext, useEffect } from 'react';
import { mutate } from 'swr';
import { useTranslation } from 'react-i18next';
import { UserRole, useHasMinRole } from '@/lib/auth';
import {
  ProjectEventsContext,
  type PresenceEntry,
} from '@/lib/contexts/ProjectEventsContext';
import { useUser } from './user';
import { projectApiPaths } from '../swr';
import { revalidateMountedCards } from './card';
import { useAppDispatch } from '../hooks';
import { addNotification } from '../slices/notifications';

// A bulk write sends one event per card; its burst becomes one refetch.
const REFRESH_DELAY_MS = 50;

/** Refetches every mounted card's data after a remote write, since any card's
 * calculated values can depend on the written card, plus the open card's
 * content and the tree when the write was to it. Only editors of the open
 * card are told who made it. */
export function useCardUpdates(
  cardKey: string | null,
  mode: PresenceEntry['mode'],
  projectPrefix?: string,
) {
  const { subscribeToCardUpdates } = useContext(ProjectEventsContext);
  const { user } = useUser();
  const canEdit = useHasMinRole(UserRole.Editor);
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  useEffect(() => {
    let refresh: ReturnType<typeof setTimeout> | undefined;
    // Depends only on the project, so a mode or card change cannot cancel a
    // pending refresh.
    const unsubscribe = subscribeToCardUpdates(() => {
      // Unmounted keys fetch nothing, so this costs only what the page shows.
      clearTimeout(refresh);
      refresh = setTimeout(
        () => void revalidateMountedCards(projectPrefix, { dataOnly: true }),
        REFRESH_DELAY_MS,
      );
    });
    return () => {
      clearTimeout(refresh);
      unsubscribe();
    };
  }, [projectPrefix, subscribeToCardUpdates]);

  useEffect(() => {
    const apiPaths = projectApiPaths(projectPrefix);
    return subscribeToCardUpdates((event) => {
      if (!cardKey || event.cardKey !== cardKey) return;
      void mutate(apiPaths.cardContent(cardKey));
      void mutate(apiPaths.cardSource(cardKey));
      void mutate(apiPaths.tree());
      if (event.userId === user?.id || !canEdit || !event.userName) return;
      dispatch(
        addNotification({
          message: t(
            mode === 'editing'
              ? 'cardUpdated.whileEditing'
              : 'cardUpdated.byOther',
            { name: event.userName },
          ),
          type: mode === 'editing' ? 'warning' : 'info',
        }),
      );
    });
  }, [
    cardKey,
    mode,
    projectPrefix,
    subscribeToCardUpdates,
    user?.id,
    canEdit,
    dispatch,
    t,
  ]);
}
