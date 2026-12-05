// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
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
import type {
  ChangeList,
  ChangeSetInfo,
  OpSummary,
  UnrecordedEdits,
} from '@cyberismo/model';
import { dropRecoveredEdits, dropUnrecordedEdits } from '@/lib/api/changesets';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useAppDispatch, useAppSelector } from '@/lib/hooks/redux';
import { useActorName, useDateFormat } from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import {
  reportDismissed,
  reportKey,
  reportShown,
} from '@/lib/slices/changesetUpdate';
import { noticeText } from '@/lib/changeReview';
import { GenericConfirmModal } from '../modals/GenericConfirmModal';
import { ReviewAlert } from './ReviewAlert';
import { UpdateChangesetButton } from './UpdateChangesetButton';
import { UpdateReportAlert } from './UpdateReport';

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

/**
 * The header of the review page: the changeset, when it started and was
 * last updated, how much of it is reviewed, and the alerts about it that
 * hold for the whole changeset.
 */
export function ReviewHeader({
  projectPrefix,
  changeSet,
  changes,
  unrecorded,
  canEdit,
  titleOf,
  onShowCard,
}: {
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  changes: ChangeList | undefined;
  /** Changes to the changeset not made through Cyberismo, if it has any. */
  unrecorded: UnrecordedEdits | undefined;
  canEdit: boolean;
  titleOf: (key: string) => string;
  /** Selects a card that an alert names. */
  onShowCard: (key: string) => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const actorName = useActorName();
  const { day, dayTime, parts } = useDateFormat();
  const [dropping, setDropping] = useState<'unrecorded' | 'recovered'>();
  const [busy, setBusy] = useState(false);
  // The update button stays while an update runs, and waits for it.
  const canUpdate = useHasMinRole(UserRole.Editor, { ignoreUpdating: true });
  const scope = { projectPrefix, changeSetId: changeSet.id };
  const report = useAppSelector(
    (state) =>
      state.changesetUpdate.reports[reportKey(projectPrefix, changeSet.id)],
  );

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
          t('changeset.reviewPage.progress', {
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
      <Stack direction="row" alignItems="flex-start" gap={2} flexWrap="wrap">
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
        {canUpdate && (
          // Level with the title, below the eyebrow.
          <Stack direction="row" gap={1} sx={{ pt: 2.5 }}>
            <UpdateChangesetButton
              projectPrefix={projectPrefix}
              changeSet={changeSet}
              blocked={!!unrecorded}
            />
          </Stack>
        )}
      </Stack>
      {changeSet.updating && (
        <ReviewAlert
          color="primary"
          icon={<SyncIcon />}
          title={t('changeset.reviewPage.header.updatingTitle')}
          cy="reviewUpdating"
        >
          {t('changeset.reviewPage.header.updating')}
        </ReviewAlert>
      )}
      {report && !changeSet.updating && (
        <UpdateReportAlert
          entry={report}
          onShow={() => dispatch(reportShown(scope))}
          onDismiss={() => dispatch(reportDismissed(scope))}
        />
      )}
      {changeSet.behind && !changeSet.updating && (
        <ReviewAlert
          color="primary"
          icon={<InfoOutlinedIcon />}
          title={
            changeSet.updatedAt
              ? t(
                  'changeset.reviewPage.header.behindSinceUpdate',
                  parts(changeSet.updatedAt),
                )
              : t(
                  'changeset.reviewPage.header.behindSinceStart',
                  parts(changeSet.created),
                )
          }
          cy="reviewBehind"
        >
          {t('changeset.reviewPage.header.behind')}
        </ReviewAlert>
      )}
      {unrecorded && (
        <ReviewAlert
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
        </ReviewAlert>
      )}
      {recovered && (
        <ReviewAlert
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
        </ReviewAlert>
      )}
      {notices.length > 0 && (
        <ReviewAlert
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
        </ReviewAlert>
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
