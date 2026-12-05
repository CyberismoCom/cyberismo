// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { CircularProgress, List, ListItem, Stack, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { OpSummary, StopQuestion } from '@cyberismo/model';
import { revertCard, useRevertPlan } from '@/lib/api/changesets';
import { ApiCallError } from '@/lib/swr';
import { useAppDispatch } from '@/lib/hooks/redux';
import { useActorName } from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import { formatDay, formatTime } from '@/lib/changeReview';
import { GenericConfirmModal } from '../modals/GenericConfirmModal';

function Changes({ ops }: { ops: OpSummary[] }) {
  const { t, i18n } = useTranslation();
  const actorName = useActorName();
  return (
    <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0 }}>
      {ops.map((op) => (
        <ListItem key={op.op}>
          <Typography level="body-sm">
            {t('changeset.reviewPage.revert.change', {
              summary: op.summary,
              name: actorName(op.actor),
              date: formatDay(op.at, i18n.language),
              time: formatTime(op.at, i18n.language),
            })}
          </Typography>
        </ListItem>
      ))}
    </List>
  );
}

/**
 * Undoes the changes to one card in two steps: the plan that the backend
 * makes shows what goes, and what else goes with it; the revert then
 * follows that plan. A later change that cannot be made without what goes
 * stops the revert; it can only be skipped, and the dialog asks once more.
 */
export function RevertCardModal({
  open,
  onClose,
  changeSetId,
  cardKey,
  title,
  titleOf,
}: {
  open: boolean;
  onClose: () => void;
  changeSetId: string;
  cardKey: string;
  title: string;
  titleOf: (key: string) => string;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const plan = useRevertPlan(open ? changeSetId : null, cardKey, {
    revalidateOnFocus: false,
  });
  const [questions, setQuestions] = useState<StopQuestion[]>();
  const [busy, setBusy] = useState(false);

  const close = () => {
    setQuestions(undefined);
    onClose();
  };

  const fail = (message: string) =>
    dispatch(addNotification({ message, type: 'error' }));

  const run = async () => {
    if (!plan.data) return;
    setBusy(true);
    try {
      // The questions of a revert can only be skipped.
      const decisions = questions
        ? Object.fromEntries(questions.map(({ id }) => [id, 'skip' as const]))
        : undefined;
      const result = await revertCard(
        changeSetId,
        cardKey,
        plan.data.planId,
        decisions,
      );
      if (result.status === 'stopped') {
        setQuestions(result.questions);
      } else if (result.status === 'failed') {
        fail(
          t('changeset.reviewPage.revert.failed', { error: result.message }),
        );
        close();
      } else {
        dispatch(
          addNotification({
            message: t('changeset.reviewPage.revert.done', { title }),
            type: 'success',
          }),
        );
        close();
      }
    } catch (error) {
      if (
        error instanceof ApiCallError &&
        error.response.status === 409 &&
        error.code === 'conflict'
      ) {
        // The changeset changed after the plan: show the plan as it is now.
        setQuestions(undefined);
        void plan.mutate();
        fail(t('changeset.reviewPage.revert.stale'));
      } else {
        fail(
          t('changeset.reviewPage.revert.failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const content = plan.loadError ? (
    <Typography level="body-md" color="danger">
      {t('changeset.reviewPage.revert.planFailed', {
        error:
          plan.loadError instanceof Error
            ? plan.loadError.message
            : String(plan.loadError),
      })}
    </Typography>
  ) : !plan.data ? (
    <CircularProgress size="sm" />
  ) : questions ? (
    <Stack gap={1.5} data-cy="revertQuestions">
      <Typography level="body-md">
        {t('changeset.reviewPage.revert.stopped')}
      </Typography>
      <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0 }}>
        {questions.map((question) => (
          <ListItem key={question.id}>
            <Typography level="body-sm">{question.message}</Typography>
          </ListItem>
        ))}
      </List>
    </Stack>
  ) : (
    <Stack gap={1.5} data-cy="revertPlan">
      <Typography level="body-md">
        {t('changeset.reviewPage.revert.intro', { title })}
      </Typography>
      <Changes ops={plan.data.drop} />
      {plan.data.collateral.length > 0 && (
        <>
          <Typography level="body-sm" textColor="text.secondary">
            {t('changeset.reviewPage.revert.collateral')}
          </Typography>
          <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0 }}>
            {plan.data.collateral.map((key) => (
              <ListItem key={key}>
                <Typography level="body-sm">{titleOf(key)}</Typography>
              </ListItem>
            ))}
          </List>
        </>
      )}
      {plan.data.dependents.length > 0 && (
        <>
          <Typography level="body-sm" textColor="text.secondary">
            {t('changeset.reviewPage.revert.dependents')}
          </Typography>
          <Changes ops={plan.data.dependents} />
        </>
      )}
    </Stack>
  );

  return (
    <GenericConfirmModal
      open={open}
      onClose={close}
      title={t('changeset.reviewPage.revert.title')}
      content={content}
      confirmText={
        questions
          ? t('changeset.reviewPage.revert.skipConfirm')
          : t('changeset.reviewPage.revert.confirm')
      }
      confirmColor="danger"
      confirmDisabled={busy || !plan.data}
      onConfirm={() => void run()}
    />
  );
}

export default RevertCardModal;
