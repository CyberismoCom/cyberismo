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

/** Refetches every mounted card's data, content and source after a remote
 * write, since any card's calculated values and the content that shows them
 * can depend on the written card, plus the tree when the write was to the
 * open card. Only editors of the open card are told who made it; of an
 * agent's write, only while they edit if `cardShowsAgentWrites`, as the
 * card then shows the write itself. */
export function useCardUpdates(
  cardKey: string | null,
  mode: PresenceEntry['mode'],
  projectPrefix?: string,
  { cardShowsAgentWrites = false }: { cardShowsAgentWrites?: boolean } = {},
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
        () => void revalidateMountedCards(projectPrefix),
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
      void mutate(apiPaths.tree());
      if (event.userId === user?.id || !canEdit || !event.userName) return;
      if (event.agentName && mode !== 'editing' && cardShowsAgentWrites) {
        return;
      }
      const name = event.agentName
        ? t('changeset.agentFor', {
            agent: event.agentName,
            person: event.userName,
          })
        : event.userName;
      dispatch(
        addNotification({
          message: t(
            mode === 'editing'
              ? 'cardUpdated.whileEditing'
              : 'cardUpdated.byOther',
            { name },
          ),
          type: mode === 'editing' ? 'warning' : 'info',
        }),
      );
    });
  }, [
    cardKey,
    mode,
    projectPrefix,
    cardShowsAgentWrites,
    subscribeToCardUpdates,
    user?.id,
    canEdit,
    dispatch,
    t,
  ]);
}
