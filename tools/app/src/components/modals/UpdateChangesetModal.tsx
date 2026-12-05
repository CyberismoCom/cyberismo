// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  LinearProgress,
  Modal,
  ModalDialog,
  Stack,
  Typography,
} from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { StopChoice, UpdateProgress } from '@cyberismo/model';
import { useChangeSet } from '@/lib/api/changesets';
import {
  cancelChangeSetUpdateRound,
  runChangeSetUpdate,
} from '@/lib/api/changesetUpdate';
import { useProject } from '@/lib/api/project';
import { panelSet } from '@/lib/slices/changeReview';
import { useAppDispatch, useAppSelector } from '@/lib/hooks/redux';
import { useActorName } from '@/lib/hooks/changeset';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import {
  updateClosed,
  updateHidden,
  questionAnswered,
  type UpdateSession,
} from '@/lib/slices/changesetUpdate';
import {
  currentStep,
  nextQuestion,
  opText,
  percentOf,
  roundDecisions,
} from '@/lib/changesetUpdate';
import { scopeBasePath } from '@/lib/changesetScope';
import { UpdateStop, type StopLookups } from '../changeset/UpdateStop';
import { UpdateReport } from '../changeset/UpdateReport';
import { PROGRESS_TRACK_SX } from '../changeset/progressTrackSx';

const RUNNING = 'changeset.update.running';

/** How far a running update is, and the change it makes now. */
function UpdateRunning({
  progress,
  onHide,
}: {
  progress: UpdateProgress | undefined;
  onHide: () => void;
}) {
  const { t } = useTranslation();
  const actorName = useActorName();
  const current = currentStep(progress);
  return (
    <>
      <DialogTitle id="update-running-title" component="h2">
        {t(`${RUNNING}.title`)}
      </DialogTitle>
      {/* Full width, as when it is a child of the dialog itself. */}
      <Divider inset="context" />
      <DialogContent sx={{ gap: 2 }} data-cy="updateRunning">
        <Typography level="body-md" textColor="text.secondary">
          {t(`${RUNNING}.intro`)}
        </Typography>
        <Stack gap={0.5}>
          <Stack direction="row" justifyContent="space-between" gap={1}>
            <Typography
              level="body-sm"
              fontWeight="lg"
              textColor="text.primary"
            >
              {current
                ? t(`${RUNNING}.change`, current)
                : t(`${RUNNING}.preparing`)}
            </Typography>
            {progress && current && (
              <Typography level="body-sm" textColor="text.tertiary">
                {t(`${RUNNING}.applied`, { count: progress.step })}
              </Typography>
            )}
          </Stack>
          <LinearProgress
            determinate
            value={progress ? percentOf(progress.step, progress.steps) : 0}
            thickness={6}
            aria-label={t(`${RUNNING}.title`)}
            sx={PROGRESS_TRACK_SX}
          />
          {progress?.op && (
            <Typography level="body-sm" textColor="text.tertiary">
              {t(`${RUNNING}.by`, {
                change: opText(t, progress.op),
                name: actorName(progress.op.actor),
              })}
            </Typography>
          )}
        </Stack>
        <Typography level="body-sm" textColor="text.tertiary">
          {t(`${RUNNING}.note`)}
        </Typography>
      </DialogContent>
      <DialogActions buttonFlex="0 0 auto">
        <Button variant="outlined" onClick={onHide} data-cy="hideUpdateButton">
          {t(`${RUNNING}.hide`)}
        </Button>
      </DialogActions>
    </>
  );
}

// What the stop dialog names by key: the titles of the changeset's cards,
// the labels of fields and the categories of workflow states.
function useStopLookups(session: UpdateSession): StopLookups {
  const { projectPrefix, changeSetId } = session;
  const { titleOf, fieldLabel } = useChangeLabels(projectPrefix, changeSetId);
  const { project } = useProject(undefined, projectPrefix);
  return {
    titleOf,
    fieldLabel,
    stateCategory: (state) =>
      project?.workflows
        .flatMap((workflow) => workflow.states)
        .find((each) => each.name === state)?.category,
  };
}

function UpdateStopped({ session }: { session: UpdateSession }) {
  const dispatch = useAppDispatch();
  const lookups = useStopLookups(session);
  const [busy, setBusy] = useState(false);
  const { projectPrefix, changeSetId, questions, answers } = session;
  const question = nextQuestion(questions, answers);
  if (!question) return null;

  const choose = (choice: StopChoice) => {
    const next = { ...answers, [question.id]: choice };
    if (nextQuestion(questions, next)) {
      dispatch(questionAnswered({ id: question.id, choice }));
      return;
    }
    // The answers of the round go in one call; the update goes on.
    void runChangeSetUpdate(
      dispatch,
      projectPrefix,
      changeSetId,
      roundDecisions(questions, next),
    );
  };

  const cancel = async () => {
    setBusy(true);
    const cancelled = await cancelChangeSetUpdateRound(
      dispatch,
      projectPrefix,
      changeSetId,
    );
    if (!cancelled) setBusy(false);
  };

  return (
    <UpdateStop
      key={question.id}
      question={question}
      lookups={lookups}
      busy={busy}
      onChoose={choose}
      onCancel={() => void cancel()}
    />
  );
}

function UpdateReportStep({ session }: { session: UpdateSession }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { projectPrefix, changeSetId, report } = session;
  const { titleOf } = useChangeLabels(projectPrefix, changeSetId);
  if (!report) return null;
  const basePath = scopeBasePath({ projectPrefix, changeSetId });
  const close = () => dispatch(updateClosed());
  return (
    <UpdateReport
      entry={report}
      basePath={basePath}
      titleOf={titleOf}
      onClose={close}
      onReview={() => {
        close();
        // The changes show in the project view, with the panel of all of
        // them open.
        dispatch(panelSet({ projectPrefix, changeSetId, open: true }));
        navigate(`${basePath}/cards`);
      }}
    />
  );
}

/**
 * The dialog of an update from the project that the user started: its
 * progress while it runs, which the user can hide, the decisions where it
 * stops, one change at a time, and its report when it completes. It shows
 * over every page, so that the user can go on elsewhere while it runs.
 */
export function UpdateChangesetModal() {
  const dispatch = useAppDispatch();
  const session = useAppSelector((state) => state.changesetUpdate.session);
  const { data: changeSet } = useChangeSet(
    session?.phase === 'running' ? session.changeSetId : null,
    undefined,
    session?.projectPrefix,
  );
  const open = !!session && !(session.phase === 'running' && session.hidden);

  // Escape and the backdrop hide a running update and close a report; a
  // stop waits for a decision.
  const onClose = () => {
    if (session?.phase === 'running') dispatch(updateHidden());
    else if (session?.phase === 'report') dispatch(updateClosed());
  };

  return (
    <Modal open={open} onClose={onClose}>
      <ModalDialog
        aria-labelledby={
          session?.phase === 'stopped'
            ? 'update-stop-title'
            : session?.phase === 'report'
              ? 'update-report-title'
              : 'update-running-title'
        }
        sx={{
          // A stop names the change and why the update stopped, and its
          // tables of values need more room than progress or a report.
          width: session?.phase === 'stopped' ? 616 : 560,
          maxWidth: '100%',
          overflowY: 'auto',
        }}
      >
        {session?.phase === 'running' && (
          <UpdateRunning
            progress={changeSet?.progress}
            onHide={() => dispatch(updateHidden())}
          />
        )}
        {session?.phase === 'stopped' && <UpdateStopped session={session} />}
        {session?.phase === 'report' && <UpdateReportStep session={session} />}
      </ModalDialog>
    </Modal>
  );
}

export default UpdateChangesetModal;
