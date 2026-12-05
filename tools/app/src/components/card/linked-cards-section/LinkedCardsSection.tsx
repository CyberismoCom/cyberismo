// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWriteLabel } from '@/lib/hooks/changeset';
import { Box, Button, IconButton, Stack, Typography } from '@mui/joy';
import { CountBadge } from '@/components/CountBadge';
import Edit from '@mui/icons-material/Edit';
import AddLink from '@mui/icons-material/AddLink';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { ExpandedLinkType } from '@/lib/definitions';
import type { CardView, Connector } from '@/lib/api/types';
import type { CalculationLink, LinkRef, QueryResult } from '@cyberismo/model';
import { shortFieldName } from '@/lib/changeReview';
import {
  linkChange,
  removedLinks,
  type TrackedCard,
} from '@/components/changeset/tracked/trackedCard';
import { findCard, getConfig, useModals } from '@/lib/utils';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useCard } from '@/lib/api';
import { useAppDispatch, useAppSelector } from '@/lib/hooks/redux';
import { setLinkedCardsExpanded } from '@/lib/slices/pageState';
import { GenericConfirmModal } from '@/components/modals';
import { EditMode } from './EditMode';
import { LinkRow } from './LinkRow';
import type { LinkFormSubmitData, LinkFormState } from './EditMode';
import { scrollBehavior } from '@/lib/scroll';

export type { LinkFormState, LinkFormSubmitData };
export { LinkForm } from './EditMode';

type LinkedCardSectionProps = {
  card: CardView;
  cards: QueryResult<'tree'>[];
  linkTypes: ExpandedLinkType[];
  connectors?: Connector[];
  preview?: boolean;
  linkFormState: LinkFormState;
  onLinkFormChange?: (state: LinkFormState) => void;
  onLinkFormSubmit?: (data: LinkFormSubmitData) => boolean | Promise<boolean>;
  onDeleteLink?: (data: CalculationLink) => void | Promise<void>;
  /**
   * The changes of a changeset to the card, while they are highlighted: the
   * links show, with the added ones marked and the removed ones back.
   */
  tracked?: TrackedCard;
};

export default function LinkedCardsSection({
  card,
  cards,
  linkTypes,
  connectors,
  preview,
  linkFormState,
  onLinkFormChange,
  onLinkFormSubmit,
  onDeleteLink,
  tracked,
}: LinkedCardSectionProps) {
  const { t } = useTranslation();
  const writeLabel = useWriteLabel();
  const { isUpdating } = useCard(card.key);
  const dispatch = useAppDispatch();
  const canEdit = useHasMinRole(UserRole.Editor);
  const expandedState = useAppSelector(
    (state) => state.page.linkedCardsExpanded,
  );
  // Highlighted changes show every link, so that none is missed.
  const expanded = expandedState || !!tracked;
  const removed = removedLinks(tracked, card.links);
  const linkChanges =
    (tracked?.change.links.added.length ?? 0) +
    (tracked?.change.links.removed.length ?? 0);
  // A removed link as the rows show links; its card may be deleted too.
  const removedRow = (ref: LinkRef): CalculationLink => ({
    key: ref.cardKey,
    linkType: ref.linkType,
    linkDescription: ref.linkDescription,
    title: tracked?.labels.titleOf(ref.cardKey) ?? ref.cardKey,
    displayName:
      linkTypes.find((type) => type.name === ref.linkType)
        ?.outboundDisplayName ?? shortFieldName(ref.linkType),
    direction: 'outbound',
    linkSource: 'user',
  });
  const deletedCard = (key: string) => !!tracked?.deleted.has(key);
  const [editing, setEditing] = useState(false);
  const [deleteLinkData, setDeleteLinkData] = useState<CalculationLink | null>(
    null,
  );

  const { modalOpen, openModal, closeModal } = useModals({
    deleteLink: false,
  });

  const sectionRef = useRef<HTMLDivElement>(null);
  const headingId = useId();

  useEffect(() => {
    if (linkFormState === 'add' || linkFormState === 'add-from-toolbar') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditing(true);
      dispatch(setLinkedCardsExpanded(true));
    } else if (linkFormState === 'hidden') {
      setEditing(false);
    }
    if (linkFormState === 'add-from-toolbar') {
      sectionRef.current?.scrollIntoView({
        behavior: scrollBehavior(),
        block: 'start',
      });
    }
  }, [linkFormState, dispatch]);

  const linkCount = card.links.length;
  const headerClickable = !editing && !expanded && linkCount > 0;

  return (
    <>
      <Box
        ref={sectionRef}
        role="region"
        aria-labelledby={headingId}
        border="1px solid"
        borderColor={
          editing ? 'primary.outlinedBorder' : 'neutral.outlinedBorder'
        }
        borderRadius="sm"
        padding={{ xs: 1, sm: 1.5 }}
        onClick={
          headerClickable
            ? () => dispatch(setLinkedCardsExpanded(true))
            : undefined
        }
        sx={
          headerClickable
            ? {
                cursor: 'pointer',
                '&:hover [data-cy="linkedCardsShowMoreButton"]': {
                  backgroundColor: 'var(--joy-palette-primary-plainHoverBg)',
                },
              }
            : undefined
        }
      >
        <Stack
          direction="row"
          alignItems="center"
          marginBottom={editing || (expanded && linkCount > 0) ? 1 : 0}
        >
          {linkCount > 0 && (
            <Box sx={{ mr: 2 }}>
              <CountBadge count={linkCount} />
            </Box>
          )}
          <Typography
            id={headingId}
            level="title-sm"
            component="h2"
            fontWeight="bold"
            flexGrow={1}
          >
            {linkCount > 0 || removed.length > 0
              ? t('linkedCards')
              : t('noLinkedCards')}
            {linkChanges > 0 && (
              <Typography
                component="span"
                level="body-xs"
                textColor="text.tertiary"
                sx={{ ml: 1, fontWeight: 'normal' }}
              >
                {t('changeset.tracked.changes', { count: linkChanges })}
              </Typography>
            )}
          </Typography>
          {!preview &&
            canEdit &&
            linkCount === 0 &&
            (editing ? (
              <Button
                variant="plain"
                color="primary"
                size="sm"
                onClick={() => {
                  setEditing(false);
                  onLinkFormChange?.('hidden');
                }}
              >
                {t('close')}
              </Button>
            ) : (
              <IconButton
                data-cy="linkedCardsAddButton"
                variant="soft"
                color="primary"
                size="sm"
                aria-label={t('linkTooltip')}
                onClick={() => {
                  setEditing(true);
                  onLinkFormChange?.('add');
                }}
              >
                <AddLink />
              </IconButton>
            ))}
          {!preview &&
            canEdit &&
            expanded &&
            linkCount > 0 &&
            (editing ? (
              <Button
                variant="plain"
                color="primary"
                size="sm"
                onClick={() => {
                  setEditing(false);
                  onLinkFormChange?.('hidden');
                }}
              >
                {t('close')}
              </Button>
            ) : (
              <IconButton
                data-cy="linkedCardsEditButton"
                variant="soft"
                color="primary"
                size="sm"
                onClick={() => {
                  setEditing(true);
                  onLinkFormChange?.('add');
                }}
              >
                <Edit />
              </IconButton>
            ))}
          {!editing && !expanded && linkCount > 0 && (
            <Button
              data-cy="linkedCardsShowMoreButton"
              variant="plain"
              color="primary"
              size="sm"
              endDecorator={
                <ExpandMoreIcon
                  sx={{
                    transition: 'transform 0.2s',
                    transform: 'rotate(0deg)',
                  }}
                />
              }
              onClick={(e) => {
                e.stopPropagation();
                dispatch(setLinkedCardsExpanded(true));
              }}
              sx={(theme) => ({
                [theme.breakpoints.down('sm')]: {
                  paddingBlock: 0,
                  minHeight: 'auto',
                },
              })}
            >
              <Box
                component="span"
                sx={{ display: { xs: 'none', sm: 'inline' } }}
              >
                {t('showMore')}
              </Box>
            </Button>
          )}
        </Stack>

        {editing ? (
          <EditMode
            card={card}
            cards={cards}
            linkTypes={linkTypes}
            connectors={connectors}
            onAddSubmit={async (data) =>
              (await onLinkFormSubmit?.(data)) ?? false
            }
            onEditSubmit={async (link, data) =>
              (await onLinkFormSubmit?.({
                ...data,
                previousLinkType: link.linkType,
                previousCardKey: link.connector
                  ? `${link.connector}:${link.key}`
                  : link.key,
                previousLinkDescription: link.linkDescription ?? '',
                previousDirection: link.direction,
              })) ?? false
            }
            onDeleteLink={(link) => {
              setDeleteLinkData(link);
              openModal('deleteLink')();
            }}
            isLoading={isUpdating()}
            isAddUpdating={isUpdating('createLink')}
            isEditUpdating={isUpdating('update')}
          />
        ) : expanded && (linkCount > 0 || removed.length > 0) ? (
          <>
            {card.links.map((link, index) => {
              const change = linkChange(tracked, link);
              return (
                <LinkRow
                  key={link.key + index}
                  link={link}
                  // A static site holds only the exported cards, which `cards` lists.
                  exported={
                    !getConfig().staticMode || findCard(cards, link.key) != null
                  }
                  change={change}
                />
              );
            })}
            {removed.map((each) => (
              <LinkRow
                key={each.stop}
                link={removedRow(each.link)}
                exported={!deletedCard(each.link.cardKey)}
                change={{
                  ...each,
                  change: 'removed',
                  note: deletedCard(each.link.cardKey)
                    ? t('changeset.tracked.cardDeleted')
                    : undefined,
                }}
              />
            ))}
            {!tracked && (
              <Box display="flex" justifyContent="flex-end">
                <Button
                  data-cy="linkedCardsShowLessButton"
                  variant="plain"
                  color="primary"
                  size="sm"
                  endDecorator={
                    <ExpandMoreIcon
                      sx={{
                        transition: 'transform 0.2s',
                        transform: 'rotate(180deg)',
                      }}
                    />
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    dispatch(setLinkedCardsExpanded(false));
                  }}
                  sx={(theme) => ({
                    [theme.breakpoints.down('sm')]: {
                      paddingBlock: 0,
                      minHeight: 'auto',
                    },
                  })}
                >
                  {t('showLess')}
                </Button>
              </Box>
            )}
          </>
        ) : null}
      </Box>

      <GenericConfirmModal
        open={modalOpen.deleteLink}
        onClose={closeModal('deleteLink')}
        onConfirm={async () => {
          if (deleteLinkData) await onDeleteLink?.(deleteLinkData);
          closeModal('deleteLink')();
        }}
        title={t('deleteLink')}
        content={t('deleteLinkConfirm')}
        confirmText={writeLabel('delete')}
      />
    </>
  );
}
