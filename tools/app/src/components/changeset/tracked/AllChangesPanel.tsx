// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Box,
  Button,
  IconButton,
  Input,
  List,
  ListItem,
  ListItemButton,
  Stack,
  Typography,
} from '@mui/joy';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CloseIcon from '@mui/icons-material/Close';
import MergeIcon from '@mui/icons-material/Merge';
import SearchIcon from '@mui/icons-material/Search';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import type { CardChange } from '@cyberismo/model';
import { CountBadge } from '@/components/CountBadge';
import { useChangeSet } from '@/lib/api/changesets';
import { cardKeyOfPage, pageOfPath } from '@/lib/changesetScope';
import { useScope } from '@/lib/hooks/changeset';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import {
  useGoToStop,
  useHighlightChanges,
  useStopLabel,
  useStopPosition,
} from '@/lib/hooks/trackedChanges';
import { partAuthors, type ChangeStop } from '@/lib/trackedChanges';
import { ChangeSetAlerts } from '../ReviewHeader';
import { MergeDiscardModals } from '../ChangeSetActions';
import { useChangeSetMerge } from '@/lib/hooks/changesetMerge';
import { StatusIcon } from '../StatusIcon';
import { UpdateChangesetButton } from '../UpdateChangesetButton';
import { AuthorMarks, Del, Ins } from './Tracked';

/** The width of the panel beside the project view. */
export const ALL_CHANGES_WIDTH = 360;

type Numbered = { stop: ChangeStop; number: number };

/**
 * The panel of all changes of the changeset, beside the project view:
 * what holds for the whole changeset, its configuration changes and its
 * cards in tree order, each card with its changes numbered as "Next
 * change" visits them, and its update, merge and discard. A change opens
 * its card or page and goes to it.
 */
export function AllChangesPanel() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { projectPrefix, changeSetId, basePath } = useScope();
  const { data: changeSet } = useChangeSet(changeSetId);
  const { setPanelOpen } = useHighlightChanges();
  const { stops, changes, index } = useStopPosition();
  const label = useStopLabel();
  const { titleOf } = useChangeLabels();
  const go = useGoToStop();
  const [search, setSearch] = useState('');
  const [confirming, setConfirming] = useState<'merge' | 'discard'>();
  const merge = useChangeSetMerge(projectPrefix, changeSet, changes);
  if (!projectPrefix || !changeSet || changeSet.status !== 'active') {
    return null;
  }
  const unrecorded = changes?.unrecordedEdits ?? changeSet.unrecordedEdits;
  const cardKey = cardKeyOfPage(pageOfPath(pathname));

  const words = search.trim().toLocaleLowerCase();
  const matches = (text: string) => text.toLocaleLowerCase().includes(words);
  const numbered: Numbered[] = stops.map((stop, at) => ({
    stop,
    number: at + 1,
  }));
  const configuration = numbered.filter(
    ({ stop }) => stop.type !== 'card' && (!words || matches(label(stop))),
  );
  // The cards in the order of their changes, each with its changes.
  const cards: { card: CardChange; stops: Numbered[] }[] = [];
  for (const each of numbered) {
    if (each.stop.type !== 'card') continue;
    const { card } = each.stop;
    const group = cards.find((entry) => entry.card.key === card.key);
    if (group) group.stops.push(each);
    else cards.push({ card, stops: [each] });
  }
  const shownCards = cards.filter(
    ({ card, stops: own }) =>
      !words ||
      matches(card.title) ||
      matches(card.key) ||
      own.some(({ stop }) => matches(label(stop))),
  );

  const stopRow = ({ stop, number }: Numbered) => (
    <ListItem key={stop.id}>
      <ListItemButton
        selected={index >= 0 && stops[index].id === stop.id}
        onClick={() => go(stop)}
        data-cy="allChangesStop"
        sx={{ gap: 1, alignItems: 'flex-start' }}
      >
        <Typography
          level="body-xs"
          textColor="text.tertiary"
          sx={{ width: 20, textAlign: 'right', flexShrink: 0, pt: 0.25 }}
        >
          {number}
        </Typography>
        <Typography level="body-sm" sx={{ flex: 1, minWidth: 0 }}>
          {label(stop)}
        </Typography>
        {stop.type === 'card' && (
          <AuthorMarks authors={partAuthors(stop.card, stop.part)} />
        )}
      </ListItemButton>
    </ListItem>
  );

  const cardSummary = (card: CardChange, count: number) =>
    card.kind === 'created'
      ? t('changeset.tracked.stop.card.created')
      : card.kind === 'deleted'
        ? t('changeset.tracked.stop.card.deleted')
        : t('changeset.tracked.changes', { count });

  return (
    <Stack
      component="aside"
      aria-labelledby="allChangesHeading"
      data-cy="allChangesPanel"
      sx={{
        width: { xs: '100%', md: ALL_CHANGES_WIDTH },
        flexShrink: 0,
        height: '100%',
        bgcolor: 'background.surface',
        borderLeft: '1px solid',
        borderColor: 'neutral.outlinedBorder',
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        gap={1}
        sx={{ px: 2, pt: 1.5, pb: 1 }}
      >
        <Typography id="allChangesHeading" level="title-lg" component="h2">
          {t('changeset.tracked.allChanges')}
        </Typography>
        <CountBadge count={stops.length} />
        <Box sx={{ flex: 1 }} />
        <IconButton
          size="sm"
          variant="plain"
          color="neutral"
          aria-label={t('changeset.tracked.closePanel')}
          onClick={() => setPanelOpen(false)}
        >
          <CloseIcon />
        </IconButton>
      </Stack>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2, pb: 2 }}>
        <Stack gap={1.5} sx={{ mb: 1.5 }}>
          <ChangeSetAlerts
            projectPrefix={projectPrefix}
            changeSet={changeSet}
            changes={changes}
            unrecorded={unrecorded}
            canEdit={merge.canAct}
            titleOf={titleOf}
            onShowCard={(key) => navigate(`${basePath}/cards/${key}`)}
            basePath={basePath}
            merge={merge}
          />
        </Stack>
        <Input
          size="sm"
          startDecorator={<SearchIcon />}
          placeholder={t('changeset.tracked.search')}
          aria-label={t('changeset.tracked.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          sx={{ mb: 1.5 }}
        />
        {configuration.length > 0 && (
          <>
            <Typography level="body-xs" fontWeight="lg" sx={{ mb: 0.5 }}>
              {t('changeset.tracked.configuration', {
                count: configuration.length,
              })}
            </Typography>
            <List size="sm" sx={{ '--ListItem-radius': '6px', mb: 1.5 }}>
              {configuration.map(stopRow)}
            </List>
          </>
        )}
        {shownCards.length > 0 && (
          <Typography level="body-xs" fontWeight="lg" sx={{ mb: 0.5 }}>
            {t('changeset.tracked.cards', { count: shownCards.length })}
          </Typography>
        )}
        {shownCards.map(({ card, stops: own }) => (
          <Box key={card.key} sx={{ mb: 1 }} data-cy="allChangesCard">
            <Stack direction="row" alignItems="center" gap={1} sx={{ px: 1 }}>
              <Typography
                level="title-sm"
                sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
              >
                {card.kind === 'created' ? (
                  <Ins>{card.title || card.key}</Ins>
                ) : card.kind === 'deleted' ? (
                  <Del>{card.title || card.key}</Del>
                ) : (
                  card.title || card.key
                )}
              </Typography>
              <Typography level="body-xs" textColor="text.tertiary">
                {cardSummary(card, own.length)}
              </Typography>
              {card.review === 'reviewed' && (
                <StatusIcon
                  icon={CheckCircleIcon}
                  color="success.plainColor"
                  label={t('changeset.reviewPage.mark.reviewed')}
                />
              )}
            </Stack>
            <List size="sm" sx={{ '--ListItem-radius': '6px' }}>
              {own.map(stopRow)}
            </List>
          </Box>
        ))}
      </Box>
      {merge.canAct && changes && (
        <Stack
          direction="row"
          gap={1}
          flexWrap="wrap"
          sx={{
            px: 2,
            py: 1.5,
            borderTop: '1px solid',
            borderColor: 'divider',
          }}
        >
          <UpdateChangesetButton
            projectPrefix={projectPrefix}
            changeSet={changeSet}
            blocked={!!unrecorded}
            behind={merge.behind}
          />
          <Button
            size="sm"
            variant="soft"
            startDecorator={<MergeIcon fontSize="small" />}
            disabled={!merge.canMerge}
            data-cy="mergeChangesetButton"
            onClick={() => setConfirming('merge')}
          >
            {t('changeset.merge.action')}
          </Button>
          <Button
            size="sm"
            variant="plain"
            color="danger"
            disabled={changeSet.updating}
            data-cy="discardChangesetButton"
            onClick={() => setConfirming('discard')}
          >
            {t('changeset.discard.action')}
          </Button>
          <MergeDiscardModals
            confirming={confirming}
            onClose={() => setConfirming(undefined)}
            projectPrefix={projectPrefix}
            changeSet={changeSet}
            changes={changes}
            warnings={merge.check?.warnings ?? []}
            cardKey={cardKey}
          />
        </Stack>
      )}
    </Stack>
  );
}

export default AllChangesPanel;
