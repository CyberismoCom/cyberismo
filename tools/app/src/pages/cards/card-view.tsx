// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { LinkFormState } from '@/components/card/linked-cards-section/LinkedCardsSection';
import {
  CardLayout,
  type CardLayoutHandle,
} from '@/components/card/CardLayout';
import CardToolbar from '@/components/toolbar/CardToolbar';
import { AgentChangeAlert } from '@/components/card/AgentChangeAlert';
import { CardChangeBanner } from '@/components/changeset/tracked/CardChangeBanner';
import { DeletedCardView } from '@/components/changeset/tracked/DeletedCardView';
import type { TrackedCard } from '@/components/changeset/tracked/trackedCard';
import { useTrackedCard } from '@/components/changeset/tracked/useTrackedCard';
import LoadingGate from '@/components/LoadingGate';
import { cardViewed } from '@/lib/actions';
import {
  useCard,
  useCardContent,
  useCardSource,
  useConnectors,
  useLinkTypes,
  useTree,
  toCardView,
} from '@/lib/api';
import { useAgentActivity } from '@/lib/api/agent-activity';
import {
  useAppDispatch,
  useListCard,
  useAppRouter,
  useParentCard,
} from '@/lib/hooks';
import { addNotification } from '@/lib/slices/notifications';
import { isEdited } from '@/lib/slices/pageState';
import { setLastPathForPrefix } from '@/lib/slices/project';
import { expandLinkTypes } from '@/lib/utils';
import { Box, Stack, Typography } from '@mui/joy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { useRequiredKeyParam } from '@/lib/hooks';

export const dynamic = 'force-dynamic';

export default function Page() {
  // use params from the url, it should always have a key
  const key = useRequiredKeyParam();
  const tracked = useTrackedCard(key);
  // A deleted card is gone from the changeset: it shows as the project has
  // it until the merge.
  if (tracked?.change.kind === 'deleted') {
    return <DeletedCardView tracked={tracked} />;
  }
  return <CardPage cardKey={key} tracked={tracked} />;
}

function CardPage({
  cardKey: key,
  tracked,
}: {
  cardKey: string;
  /** The changes of the changeset to the card, while they are highlighted. */
  tracked?: TrackedCard;
}) {
  const { projectPrefix } = useParams();

  const {
    card: cardData,
    loadError: dataError,
    createLink,
    deleteLink,
    editLink,
    updateCard,
  } = useCard(key);
  const { cardContent, loadError: contentError } = useCardContent(key);
  const { cardSource, loadError: sourceError } = useCardSource(key);
  const error = dataError ?? contentError ?? sourceError;

  const card = useMemo(
    () => toCardView(cardData, cardContent, cardSource),
    [cardData, cardContent, cardSource],
  );

  const { tree } = useTree();

  const parent = useParentCard(key);

  const listCard = useListCard(key);

  const { linkTypes } = useLinkTypes();

  const { connectors } = useConnectors();

  const dispatch = useAppDispatch();

  const router = useAppRouter();

  const { t } = useTranslation();

  const [linkFormState, setLinkFormState] = useState<LinkFormState>('hidden');
  const [isEditing, setIsEditing] = useState(false);
  const [prevKey, setPrevKey] = useState(key);
  if (key !== prevKey) {
    setPrevKey(key);
    setLinkFormState('hidden');
  }

  const layoutRef = useRef<CardLayoutHandle>(null);

  // What agents write to the card while it is open.
  const agentActivity = useAgentActivity(key);

  // The card editors drop their drafts when the card changes, so the
  // unsaved-changes navigation guard must be cleared with them.
  useEffect(() => {
    dispatch(isEdited(false));
  }, [key, dispatch]);

  useEffect(() => {
    if (listCard) {
      dispatch(
        cardViewed({
          key: listCard.key,
          children: listCard?.children?.map((c) => c.key) ?? [],
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }, [listCard, dispatch]);

  // A card that no longer resolves must not stay the project's remembered
  // entry point, or every reopen replays it and lands back on this error.
  // Cards deleted in-app are handled by afterDelete below; this covers the
  // ones that disappeared elsewhere (another session, the CLI).
  useEffect(() => {
    if (error && projectPrefix) {
      dispatch(setLastPathForPrefix({ prefix: projectPrefix, path: '/cards' }));
    }
  }, [error, projectPrefix, dispatch]);

  if (error) {
    let errorMessage = t('unknownError');
    if (error instanceof Error) {
      errorMessage = error.message;
    }
    return <Typography level="title-md">{errorMessage}</Typography>;
  }

  const expandedLinkTypes =
    linkTypes && card?.cardType
      ? expandLinkTypes(linkTypes, card?.cardType || '')
      : [];

  return (
    <Stack height="100%">
      <CardToolbar
        cardKey={key}
        onInsertLink={() => setLinkFormState('add-from-toolbar')}
        afterDelete={() =>
          router.push(parent ? `/cards/${parent.key}` : '/cards')
        }
        linkButtonDisabled={expandedLinkTypes.length === 0}
        onAttachmentAdded={() => layoutRef.current?.enterBodyEdit()}
        presenceMode={isEditing ? 'editing' : 'viewing'}
        agents={agentActivity.present}
      />
      <Box flexGrow={1} minHeight={0}>
        <LoadingGate values={[card, tree]}>
          <CardLayout
            ref={layoutRef}
            cards={tree!}
            card={card!}
            connectors={connectors ?? []}
            onEditingChange={setIsEditing}
            notice={
              <>
                {agentActivity.latest && (
                  <AgentChangeAlert
                    cardKey={key}
                    write={agentActivity.latest}
                  />
                )}
                {tracked && <CardChangeBanner tracked={tracked} />}
              </>
            }
            tracked={tracked}
            onMetadataUpdate={async (update) => {
              await updateCard(update);
            }}
            onContentSave={async (content) => {
              await updateCard({ content });
              dispatch(
                addNotification({
                  message: t('saveCard.success'),
                  type: 'success',
                }),
              );
            }}
            linkTypes={expandedLinkTypes}
            onLinkFormSubmit={async (data) => {
              try {
                const linkType = linkTypes?.find(
                  (lt) => lt.name === data.linkType,
                );
                if (!linkType) {
                  throw new Error('Link type not found');
                }

                // Determine target: card key for local, connector:itemKey for external
                const target =
                  data.connector !== 'card'
                    ? `${data.connector}:${data.externalItemKey}`
                    : data.cardKey;

                // Handle both regular form and modal form submissions
                if (
                  data.previousLinkDescription !== undefined &&
                  data.previousLinkType !== undefined &&
                  data.previousCardKey !== undefined &&
                  data.previousDirection !== undefined
                ) {
                  // This is coming from edit link modal
                  await editLink(
                    target,
                    data.direction,
                    data.linkType,
                    data.previousLinkType,
                    data.previousCardKey,
                    data.previousDirection,
                    linkType.enableLinkDescription
                      ? data.linkDescription
                      : undefined,
                    data.previousLinkDescription,
                  );
                  return true;
                } else {
                  // This is a new link creation
                  await createLink(
                    target,
                    data.linkType,
                    linkType.enableLinkDescription
                      ? data.linkDescription
                      : undefined,
                    data.direction,
                  );
                  return true;
                }
              } catch (error) {
                dispatch(
                  addNotification({
                    message: error instanceof Error ? error.message : '',
                    type: 'error',
                  }),
                );
                return false;
              }
            }}
            linkFormState={linkFormState}
            onLinkFormChange={(state) => setLinkFormState(state)}
            onDeleteLink={async (data) => {
              try {
                const target = data.connector
                  ? `${data.connector}:${data.key}`
                  : data.key;
                await deleteLink(
                  target,
                  data.direction,
                  data.linkType,
                  data.linkDescription,
                );
                dispatch(
                  addNotification({
                    message: t('deleteLinkSuccess'),
                    type: 'success',
                  }),
                );
              } catch (error) {
                dispatch(
                  addNotification({
                    message: error instanceof Error ? error.message : '',
                    type: 'error',
                  }),
                );
              }
            }}
          />
        </LoadingGate>
      </Box>
    </Stack>
  );
}
