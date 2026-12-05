// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Divider,
  Link as JoyLink,
  List,
  ListItem,
  Stack,
  Typography,
} from '@mui/joy';
import CallSplitIcon from '@mui/icons-material/CallSplit';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import SyncIcon from '@mui/icons-material/Sync';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { useTranslation } from 'react-i18next';
import type { ChangeList, ChangeSetInfo, OpSummary } from '@cyberismo/model';
import { dropRecoveredEdits, dropUnrecordedEdits } from '@/lib/api/changesets';
import { useAppDispatch } from '@/lib/hooks/redux';
import { useActorName } from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import { formatDay, formatTime, noticeText } from '@/lib/changeReview';
import { GenericConfirmModal } from '../modals/GenericConfirmModal';

// How many files an alert names before it says how many more there are.
const FILES_SHOWN = 5;

function FileList({ files }: { files: string[] }) {
  const { t } = useTranslation();
  const more = files.length - FILES_SHOWN;
  return (
    <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0, mt: 0.5 }}>
      {files.slice(0, FILES_SHOWN).map((file) => (
        <ListItem key={file}>
          <Typography level="body-sm" fontFamily="code" textColor="inherit">
            {file}
          </Typography>
        </ListItem>
      ))}
      {more > 0 && (
        <ListItem>
          {t('changeset.reviewPage.header.moreFiles', { count: more })}
        </ListItem>
      )}
    </List>
  );
}

/** An alert under the page header, with its one action at the end. */
function HeaderAlert({
  color,
  icon,
  title,
  children,
  action,
  cy,
}: {
  color: 'primary' | 'warning' | 'neutral';
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  cy?: string;
}) {
  return (
    <Alert
      role="status"
      variant="soft"
      color={color}
      startDecorator={icon}
      endDecorator={action}
      data-cy={cy}
      sx={{
        alignItems: 'flex-start',
        ...(color === 'warning' && { color: 'warning.plainColor' }),
      }}
    >
      <div>
        <b>{title}</b> {children}
      </div>
    </Alert>
  );
}

/**
 * The header of the review page: the changeset, when it started and was
 * last updated, how much of it is reviewed, and the alerts about it that
 * hold for the whole changeset. `actions` go to the right of the title.
 */
export function ReviewHeader({
  changeSet,
  changes,
  canEdit,
  actions,
  titleOf,
  onShowCard,
}: {
  changeSet: ChangeSetInfo;
  changes: ChangeList | undefined;
  canEdit: boolean;
  actions?: ReactNode;
  titleOf: (key: string) => string;
  /** Selects a card that an alert names. */
  onShowCard: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const dispatch = useAppDispatch();
  const actorName = useActorName();
  const [dropping, setDropping] = useState<'unrecorded' | 'recovered'>();
  const [busy, setBusy] = useState(false);
  const day = (iso: string) => formatDay(iso, i18n.language);
  const dayTime = (iso: string) =>
    t('changeset.reviewPage.history.at', {
      date: day(iso),
      time: formatTime(iso, i18n.language),
    });

  const unrecorded = changes?.unrecordedEdits ?? changeSet.unrecordedEdits;
  const hasUnrecorded =
    !!unrecorded && (unrecorded.dirty || unrecorded.commits.length > 0);
  const recovered = changeSet.recoveredEdits;
  const notices = changes?.notices ?? [];
  const ops = new Map<string, OpSummary>();
  for (const card of changes?.cards ?? []) {
    for (const op of card.ops) ops.set(op.op, op);
  }

  const meta = [
    t('changeset.reviewPage.header.started', {
      date: day(changeSet.created),
      name: actorName(changeSet.owner),
    }),
    ...(changeSet.updatedAt
      ? [
          t('changeset.reviewPage.header.updated', {
            date: dayTime(changeSet.updatedAt),
          }),
        ]
      : []),
    ...(changes
      ? [
          t('changeset.reviewPage.header.reviewed', {
            reviewed: changes.counts.reviewed,
            count: changes.counts.cards,
          }),
        ]
      : []),
  ].join(' · ');

  const drop = async () => {
    const which = dropping;
    if (!which) return;
    setBusy(true);
    try {
      if (which === 'unrecorded') {
        await dropUnrecordedEdits(changeSet.id);
      } else {
        // The write reads the changeset again, without its saved edits.
        await dropRecoveredEdits(changeSet.id);
      }
      dispatch(
        addNotification({
          message: t(`changeset.reviewPage.${which}.dropped`),
          type: 'success',
        }),
      );
      setDropping(undefined);
    } catch (error) {
      dispatch(
        addNotification({
          message: t(`changeset.reviewPage.${which}.failed`, {
            error: error instanceof Error ? error.message : String(error),
          }),
          type: 'error',
        }),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap={1.5} sx={{ pt: 2 }} component="header">
      <Stack direction="row" alignItems="flex-start" gap={2}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography
            level="body-sm"
            textColor="text.tertiary"
            startDecorator={<CallSplitIcon sx={{ fontSize: 16 }} />}
          >
            {t('changeset.reviewPage.header.eyebrow')}
          </Typography>
          <Typography level="h3" component="h1" sx={{ mt: 0.25, mb: 0.5 }}>
            {changeSet.title}
          </Typography>
          <Typography
            level="body-sm"
            textColor="text.tertiary"
            data-cy="reviewMeta"
          >
            {meta}
          </Typography>
        </Box>
        {actions && (
          // Level with the title, under the eyebrow.
          <Stack direction="row" gap={1} sx={{ pt: 2.5 }}>
            {actions}
          </Stack>
        )}
      </Stack>
      {changeSet.updating && (
        <HeaderAlert
          color="primary"
          icon={<SyncIcon />}
          title={t('changeset.reviewPage.header.updatingTitle')}
          cy="reviewUpdating"
        >
          {t('changeset.reviewPage.header.updating')}
        </HeaderAlert>
      )}
      {changeSet.behind && !changeSet.updating && (
        <HeaderAlert
          color="primary"
          icon={<InfoOutlinedIcon />}
          title={
            changeSet.updatedAt
              ? t('changeset.reviewPage.header.behindSinceUpdate', {
                  date: dayTime(changeSet.updatedAt),
                })
              : t('changeset.reviewPage.header.behindSinceStart', {
                  date: dayTime(changeSet.created),
                })
          }
          cy="reviewBehind"
        >
          {t('changeset.reviewPage.header.behind')}
        </HeaderAlert>
      )}
      {hasUnrecorded && unrecorded && (
        <HeaderAlert
          color="warning"
          icon={<WarningAmberIcon />}
          title={t('changeset.reviewPage.unrecorded.title')}
          cy="unrecordedEdits"
          action={
            canEdit && (
              <Button
                size="sm"
                variant="plain"
                color="danger"
                onClick={() => setDropping('unrecorded')}
              >
                {t('changeset.reviewPage.unrecorded.drop')}
              </Button>
            )
          }
        >
          {t('changeset.reviewPage.unrecorded.body')}
          {unrecorded.files.length > 0 && <FileList files={unrecorded.files} />}
          {unrecorded.commits.length > 0 && (
            <div>
              {t('changeset.reviewPage.unrecorded.commits', {
                count: unrecorded.commits.length,
              })}
            </div>
          )}
        </HeaderAlert>
      )}
      {recovered && (
        <HeaderAlert
          color="neutral"
          icon={<InfoOutlinedIcon />}
          title={t('changeset.reviewPage.recovered.title', {
            date: dayTime(recovered.at),
          })}
          cy="recoveredEdits"
          action={
            canEdit && (
              <Button
                size="sm"
                variant="plain"
                color="danger"
                onClick={() => setDropping('recovered')}
              >
                {t('changeset.reviewPage.recovered.drop')}
              </Button>
            )
          }
        >
          {t('changeset.reviewPage.recovered.body', { ref: recovered.ref })}
          <FileList files={recovered.files} />
        </HeaderAlert>
      )}
      {notices.length > 0 && (
        <HeaderAlert
          color="neutral"
          icon={<InfoOutlinedIcon />}
          title={t('changeset.reviewPage.notices.title')}
          cy="listNotices"
        >
          <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0 }}>
            {notices.map((notice) => (
              <ListItem key={`${notice.kind}-${notice.opId}`}>
                <span>
                  {noticeText(t, notice, ops.get(notice.opId), titleOf)}{' '}
                  {notice.cards
                    .filter((key) => changes?.cards.some((c) => c.key === key))
                    .slice(0, 1)
                    .map((key) => (
                      <JoyLink
                        key={key}
                        component="button"
                        type="button"
                        level="body-sm"
                        onClick={() => onShowCard(key)}
                      >
                        {t('changeset.reviewPage.notices.show')}
                      </JoyLink>
                    ))}
                </span>
              </ListItem>
            ))}
          </List>
        </HeaderAlert>
      )}
      <Divider />
      <GenericConfirmModal
        open={dropping !== undefined}
        onClose={() => setDropping(undefined)}
        title={
          dropping ? t(`changeset.reviewPage.${dropping}.confirmTitle`) : ''
        }
        content={
          dropping === 'unrecorded'
            ? t('changeset.reviewPage.unrecorded.confirmBody')
            : t('changeset.reviewPage.recovered.confirmBody', {
                count: recovered?.files.length ?? 0,
              })
        }
        confirmText={
          dropping ? t(`changeset.reviewPage.${dropping}.confirm`) : ''
        }
        confirmColor="danger"
        confirmDisabled={busy}
        onConfirm={() => void drop()}
      />
    </Stack>
  );
}

export default ReviewHeader;
