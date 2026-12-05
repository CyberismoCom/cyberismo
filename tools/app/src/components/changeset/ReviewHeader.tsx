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
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import MergeIcon from '@mui/icons-material/Merge';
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
import { FileList } from './FileList';
import { MergeBlockedAlert } from './MergeBlockedAlert';
import { ReviewAlert } from './ReviewAlert';
import { MergeDiscardModals } from './ChangeSetActions';
import { useChangeSetMerge } from '@/lib/hooks/changesetMerge';
import { UpdateChangesetButton } from './UpdateChangesetButton';
import { UpdateReportAlert } from './UpdateReport';

/**
 * The header of the review page: the changeset, when it started and was
 * last updated, how much of it is reviewed, its actions (update, merge and
 * discard), and the alerts about it that hold for the whole changeset. The
 * merge check says whether Merge is available; when it is not, an alert
 * names the cause. A merged changeset is shown as it was merged, without
 * actions.
 */
export function ReviewHeader({
  projectPrefix,
  changeSet,
  changes,
  unrecorded,
  canEdit,
  titleOf,
  onShowCard,
  basePath,
  cardKey,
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
  /** Where the pages of the changeset are, for the links of the alerts. */
  basePath: string;
  /** The card that the page shows, which the project shows after a merge. */
  cardKey?: string;
}) {
  const { t } = useTranslation();
  const actorName = useActorName();
  const { day, dayTime } = useDateFormat();
  const [confirming, setConfirming] = useState<'merge' | 'discard'>();
  const open = changeSet.status === 'active';
  const merge = useChangeSetMerge(projectPrefix, changeSet, changes);
  const { canAct, canMerge, behind } = merge;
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

  return (
    <Stack gap={1.5} sx={{ pt: 2 }} component="header">
      <Stack direction="row" alignItems="flex-start" gap={2} flexWrap="wrap">
        {/* The actions go under the title when both do not fit. */}
        <Box sx={{ flex: '1 1 280px', minWidth: 0 }}>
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
        {canAct && open && (
          // Level with the title, below the eyebrow.
          <Stack
            direction="row"
            alignItems="center"
            gap={1}
            sx={{ pt: 2.5, whiteSpace: 'nowrap' }}
          >
            <UpdateChangesetButton
              projectPrefix={projectPrefix}
              changeSet={changeSet}
              blocked={!!unrecorded}
              behind={behind}
            />
            <Button
              size="sm"
              // Disabled, it has the neutral fill and no border.
              variant="solid"
              startDecorator={<MergeIcon fontSize="small" />}
              disabled={!canMerge}
              data-cy="mergeChangesetButton"
              onClick={() => setConfirming('merge')}
            >
              {t('changeset.merge.action')}
            </Button>
            <Button
              size="sm"
              variant="plain"
              color="danger"
              disabled={changeSet.updating || !changes}
              data-cy="discardChangesetButton"
              onClick={() => setConfirming('discard')}
            >
              {t('changeset.discard.action')}
            </Button>
          </Stack>
        )}
      </Stack>
      <ChangeSetAlerts
        projectPrefix={projectPrefix}
        changeSet={changeSet}
        changes={changes}
        unrecorded={unrecorded}
        canEdit={canEdit}
        titleOf={titleOf}
        onShowCard={onShowCard}
        basePath={basePath}
        merge={merge}
      />
      <Divider />
      {changes && open && (
        <MergeDiscardModals
          confirming={confirming}
          onClose={() => setConfirming(undefined)}
          projectPrefix={projectPrefix}
          changeSet={changeSet}
          changes={changes}
          warnings={merge.check?.warnings ?? []}
          cardKey={cardKey}
          titleOf={titleOf}
        />
      )}
    </Stack>
  );
}

/**
 * The alerts about a changeset that hold for the whole of it: merged,
 * updating, the report of its last update, behind the project, what stops
 * its merge, changes not made through Cyberismo, saved edits and the
 * notices of its updates. Shown on the review page and in the panel of all
 * changes.
 */
export function ChangeSetAlerts({
  projectPrefix,
  changeSet,
  changes,
  unrecorded,
  canEdit,
  titleOf,
  onShowCard,
  basePath,
  merge,
}: {
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  changes: ChangeList | undefined;
  unrecorded: UnrecordedEdits | undefined;
  canEdit: boolean;
  titleOf: (key: string) => string;
  onShowCard: (key: string) => void;
  basePath: string;
  merge: ReturnType<typeof useChangeSetMerge>;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const actorName = useActorName();
  const { dayTime, parts } = useDateFormat();
  const [dropping, setDropping] = useState<'unrecorded' | 'recovered'>();
  const [busy, setBusy] = useState(false);
  const open = changeSet.status === 'active';
  const merged = changeSet.status === 'merged' ? changeSet.merged : undefined;
  const { canAct, cause, checkError, checkAgain, behind } = merge;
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
    <>
      {merged && (
        <ReviewAlert
          color="success"
          icon={<CheckCircleOutlineIcon />}
          title={t('changeset.merge.mergedOn', {
            ...parts(merged.at),
            name: actorName(merged.by),
          })}
          cy="reviewMerged"
        >
          {t('changeset.merge.mergedBody')}
        </ReviewAlert>
      )}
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
      {open && behind && !changeSet.updating && (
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
      {canAct && open && !changeSet.updating && (
        <MergeBlockedAlert
          cause={cause}
          error={checkError}
          onCheckAgain={() => void checkAgain()}
          projectPrefix={projectPrefix}
          basePath={basePath}
          changes={changes}
          titleOf={titleOf}
        />
      )}
      {open && unrecorded && (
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
    </>
  );
}

export default ReviewHeader;
