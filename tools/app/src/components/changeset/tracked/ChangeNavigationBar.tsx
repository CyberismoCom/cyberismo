// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box, Button, Stack, Typography } from '@mui/joy';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import DifferenceOutlinedIcon from '@mui/icons-material/DifferenceOutlined';
import PlaylistAddCheckIcon from '@mui/icons-material/PlaylistAddCheck';
import { useTranslation } from 'react-i18next';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import {
  useGoToStop,
  useHighlightChanges,
  useStopLabel,
  useStopPosition,
} from '@/lib/hooks/trackedChanges';
import type { ChangeStop } from '@/lib/trackedChanges';

/** The height of the bar, which the page under it leaves room for. */
export const CHANGE_BAR_HEIGHT = 44;

/**
 * The bar under the app bar while changes are highlighted: where the user
 * is among the changes, the way to the previous and the next one, how many
 * cards are not reviewed, and the panel of all changes.
 */
export function ChangeNavigationBar() {
  const { t } = useTranslation();
  const { panelOpen, setPanelOpen } = useHighlightChanges();
  const { stops, changes, index } = useStopPosition();
  const label = useStopLabel();
  const { titleOf } = useChangeLabels();
  const go = useGoToStop();
  const current = index >= 0 ? stops[index] : undefined;

  const where = (stop: ChangeStop) =>
    stop.type !== 'card'
      ? label(stop)
      : stop.part.kind === 'card'
        ? t('changeset.tracked.bar.whole', {
            change: label(stop),
            title: stop.card.title || titleOf(stop.card.key),
          })
        : t('changeset.tracked.bar.inCard', {
            change: label(stop),
            title: stop.card.title || titleOf(stop.card.key),
          });

  // Off a change, "Next" goes to the first one and "Previous" to the last.
  const previous = current ? stops[index - 1] : stops[stops.length - 1];
  const next = current ? stops[index + 1] : stops[0];
  const notReviewed = changes
    ? changes.counts.notReviewed + changes.counts.changedAfterReview
    : 0;

  return (
    <Stack
      role="toolbar"
      aria-label={t('changeset.tracked.bar.label')}
      direction="row"
      alignItems="center"
      gap={1}
      data-cy="changeNavigationBar"
      sx={{
        height: CHANGE_BAR_HEIGHT,
        flexShrink: 0,
        px: 2,
        boxSizing: 'border-box',
        bgcolor: 'primary.softBg',
        color: 'primary.softColor',
        borderBottom: '1px solid',
        borderColor: 'primary.outlinedBorder',
        overflowX: 'auto',
        whiteSpace: 'nowrap',
      }}
    >
      <DifferenceOutlinedIcon sx={{ fontSize: 20 }} />
      <Typography
        level="title-sm"
        textColor="inherit"
        sx={{ display: { xs: 'none', md: 'block' } }}
      >
        {t('changeset.tracked.bar.title')}
      </Typography>
      <Box sx={{ flex: 1 }} />
      <Button
        size="sm"
        variant="outlined"
        startDecorator={<ArrowBackIcon />}
        disabled={!previous}
        data-cy="previousChangeButton"
        onClick={() => previous && go(previous)}
      >
        {t('changeset.tracked.bar.previous')}
      </Button>
      <Typography
        level="body-sm"
        textColor="inherit"
        aria-live="polite"
        data-cy="changePosition"
        sx={{
          minWidth: { md: 330 },
          textAlign: 'center',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {current ? (
          <>
            <b>
              {t('changeset.tracked.bar.position', {
                position: index + 1,
                count: stops.length,
              })}
            </b>
            {' · '}
            {where(current)}
          </>
        ) : (
          t('changeset.tracked.changes', { count: stops.length })
        )}
      </Typography>
      <Button
        size="sm"
        variant="outlined"
        endDecorator={<ArrowForwardIcon />}
        disabled={!next}
        data-cy="nextChangeButton"
        onClick={() => next && go(next)}
      >
        {t('changeset.tracked.bar.next')}
      </Button>
      <Box sx={{ flex: 1 }} />
      {changes && (
        <Typography
          level="body-sm"
          textColor="inherit"
          sx={{ display: { xs: 'none', lg: 'block' } }}
        >
          {t('changeset.tracked.bar.notReviewed', {
            count: changes.counts.cards,
            notReviewed,
          })}
        </Typography>
      )}
      <Button
        size="sm"
        variant="plain"
        startDecorator={<PlaylistAddCheckIcon />}
        aria-pressed={panelOpen}
        data-cy="allChangesButton"
        onClick={() => setPanelOpen(!panelOpen)}
      >
        {t('changeset.tracked.allChanges')}
      </Button>
    </Stack>
  );
}

export default ChangeNavigationBar;
