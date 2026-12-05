// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/joy';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import HistoryIcon from '@mui/icons-material/History';
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlined';
import UndoIcon from '@mui/icons-material/Undo';
import { useTranslation } from 'react-i18next';
import type { ActorRef, CardHistoryEntry } from '@cyberismo/model';
import { historyEntries } from '@/lib/changeReview';
import { useDateFormat } from '@/lib/hooks/changeset';
import { ActorMark } from './ActorMark';
import { StatusIcon } from './StatusIcon';

function Entry({ mark, children }: { mark: ReactNode; children: ReactNode }) {
  return (
    <Stack component="li" direction="row" gap={1.25} alignItems="flex-start">
      <Box sx={{ width: 24, display: 'flex', justifyContent: 'center' }}>
        {mark}
      </Box>
      <Typography
        level="body-sm"
        textColor="text.secondary"
        component="div"
        sx={{ minWidth: 0 }}
      >
        {children}
      </Typography>
    </Stack>
  );
}

function Lapsed({ text }: { text: string }) {
  return (
    <Typography
      level="body-xs"
      startDecorator={<HistoryIcon sx={{ fontSize: 14 }} />}
      // A line of its own: in the text of an entry, Joy sets it inline.
      sx={{ color: 'warning.plainColor', mt: 0.25, display: 'flex' }}
    >
      {text}
    </Typography>
  );
}

/**
 * The history of a changed card, oldest first: each change with who made
 * it and when, the review marks, and where a mark lapsed.
 */
export function ChangeHistory({
  history,
  userId,
  titleOf,
}: {
  history: CardHistoryEntry[];
  /** The user's id, so that their own marks say "You". */
  userId?: string;
  /** The title of a card, for a change made through another card. */
  titleOf: (key: string) => string;
}) {
  const { t } = useTranslation();
  const { dayTime } = useDateFormat();
  // A line of its own: in the text of an entry, Joy sets it inline.
  const time = (iso: string) => (
    <Typography
      level="body-xs"
      textColor="text.tertiary"
      component="div"
      sx={{ display: 'block' }}
    >
      {dayTime(iso)}
    </Typography>
  );
  const byWhom = (by: ActorRef, mine: string, theirs: string) =>
    by.id === userId && !by.agent ? t(mine) : t(theirs, { name: by.name });
  const entries = historyEntries(history);

  return (
    <Box component="aside" aria-label={t('changeset.reviewPage.history.title')}>
      <Stack direction="row" alignItems="baseline" gap={1} sx={{ mb: 1 }}>
        <Typography level="title-md" component="h3">
          {t('changeset.reviewPage.history.title')}
        </Typography>
        <Typography level="body-xs" textColor="text.tertiary">
          {t('changeset.reviewPage.history.count', { count: entries.length })}
        </Typography>
      </Stack>
      <Stack
        component="ol"
        data-cy="changeHistory"
        gap={1.75}
        sx={{
          listStyle: 'none',
          m: 0,
          p: 0,
          pl: 1.5,
          borderLeft: '2px solid',
          borderColor: 'neutral.outlinedBorder',
        }}
      >
        {entries.map((entry, index) => {
          switch (entry.kind) {
            case 'op': {
              const { op } = entry;
              return (
                <Entry key={op.op} mark={<ActorMark actor={op.actor} />}>
                  <Typography fontWeight="lg" textColor="text.primary">
                    {op.actor.agent ? op.actor.agent.name : op.actor.name}
                  </Typography>
                  {op.actor.agent && (
                    <Typography level="body-xs" textColor="text.tertiary">
                      {' '}
                      {t('changeset.reviewPage.history.agentFor', {
                        person: op.actor.name,
                      })}
                    </Typography>
                  )}
                  <div>{op.summary}</div>
                  {op.via?.card && (
                    <Typography
                      level="body-xs"
                      textColor="text.tertiary"
                      component="div"
                      sx={{ display: 'block' }}
                    >
                      {t('changeset.reviewPage.history.via', {
                        card: titleOf(op.via.card),
                      })}
                    </Typography>
                  )}
                  {time(op.at)}
                  {entry.lapsed && (
                    <Lapsed text={t('changeset.reviewPage.history.lapsed')} />
                  )}
                </Entry>
              );
            }
            case 'reviewed':
            case 'unreviewed':
              return (
                <Entry
                  key={`${entry.kind}-${index}`}
                  mark={
                    entry.kind === 'reviewed' ? (
                      <StatusIcon
                        icon={CheckCircleOutlineIcon}
                        color="success.plainColor"
                        size={20}
                      />
                    ) : (
                      <StatusIcon
                        icon={RemoveCircleOutlineIcon}
                        color="text.icon"
                        size={20}
                      />
                    )
                  }
                >
                  {entry.kind === 'reviewed'
                    ? byWhom(
                        entry.by,
                        'changeset.reviewPage.history.youReviewed',
                        'changeset.reviewPage.history.reviewed',
                      )
                    : byWhom(
                        entry.by,
                        'changeset.reviewPage.history.youUnreviewed',
                        'changeset.reviewPage.history.unreviewed',
                      )}
                  {time(entry.at)}
                </Entry>
              );
            case 'review-lapsed':
              return (
                <Entry
                  key={`lapsed-${index}`}
                  mark={
                    <StatusIcon
                      icon={HistoryIcon}
                      color="warning.plainColor"
                      size={20}
                    />
                  }
                >
                  {entry.cause === 'update'
                    ? t('changeset.reviewPage.history.lapsedUpdate')
                    : entry.cause === 'revert'
                      ? t('changeset.reviewPage.history.lapsedRevert')
                      : t('changeset.reviewPage.history.lapsed')}
                  {time(entry.at)}
                </Entry>
              );
            case 'review-cleared':
              return (
                <Entry
                  key={`cleared-${index}`}
                  mark={
                    <StatusIcon icon={UndoIcon} color="text.icon" size={20} />
                  }
                >
                  {byWhom(
                    entry.by,
                    'changeset.reviewPage.history.youCleared',
                    'changeset.reviewPage.history.cleared',
                  )}
                  {time(entry.at)}
                </Entry>
              );
          }
        })}
      </Stack>
    </Box>
  );
}

export default ChangeHistory;
