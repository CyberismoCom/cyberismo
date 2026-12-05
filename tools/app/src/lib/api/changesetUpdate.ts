// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mutate } from 'swr';
import i18n from 'i18next';
import type { ChangeSetInfo } from '@cyberismo/model';
import {
  ApiCallError,
  changeSetApiPaths,
  revalidateChangeSetSummary,
} from '../swr';
import type { AppDispatch } from '../store';
import { addNotification } from '../slices/notifications';
import {
  updateClosed,
  updateCompleted,
  updateRunning,
  updateStopped,
} from '../slices/changesetUpdate';
import type { StopAnswers } from '../changesetUpdate';
import { cancelChangeSetUpdate, updateChangeSet } from './changesets';

/**
 * Whether an error says that something else holds the changeset now, such
 * as an update or a merge (409 `changeset-busy`).
 */
export function isChangeSetBusy(error: unknown): boolean {
  return (
    error instanceof ApiCallError &&
    error.response.status === 409 &&
    error.code === 'changeset-busy'
  );
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function notifyError(dispatch: AppDispatch, error: unknown) {
  dispatch(
    addNotification({
      message: isChangeSetBusy(error)
        ? i18n.t('changeset.update.busy')
        : i18n.t('changeset.update.failedToStart', {
            error: errorText(error),
          }),
      type: 'error',
    }),
  );
}

// Marks the cached changeset as updating, or not, until it is read again.
function setUpdating(projectPrefix: string, changeSetId: string, on: boolean) {
  void mutate<ChangeSetInfo>(
    changeSetApiPaths(projectPrefix).one(changeSetId),
    (info) => info && { ...info, updating: on, progress: undefined },
    { revalidate: false },
  );
}

/**
 * Updates a changeset from the project, and follows the update in the
 * store: the dialog shows it while it runs, the questions where it stops,
 * and the report when it completes. "Up to date", a failure and an error
 * end it with a notification.
 * @param decisions The answers of the round the update stopped at, if it
 *   goes on after a stop.
 */
export async function runChangeSetUpdate(
  dispatch: AppDispatch,
  projectPrefix: string,
  changeSetId: string,
  decisions?: StopAnswers,
): Promise<void> {
  dispatch(updateRunning({ projectPrefix, changeSetId }));
  // The changeset is read-only from now on: say so at once, before the
  // first progress event arrives.
  setUpdating(projectPrefix, changeSetId, true);
  try {
    const result = await updateChangeSet(changeSetId, decisions, projectPrefix);
    // The update has ended: the page is not read-only while the changeset
    // is read again.
    setUpdating(projectPrefix, changeSetId, false);
    switch (result.status) {
      case 'up-to-date':
        dispatch(updateClosed());
        dispatch(
          addNotification({
            message: i18n.t('changeset.update.upToDate'),
            type: 'info',
          }),
        );
        break;
      case 'stopped':
        dispatch(updateStopped(result.questions));
        break;
      case 'updated':
        dispatch(
          updateCompleted({ report: result, at: new Date().toISOString() }),
        );
        break;
      case 'failed':
        dispatch(updateClosed());
        dispatch(
          addNotification({
            message: i18n.t('changeset.update.failed', {
              error: result.message,
            }),
            type: 'error',
          }),
        );
        break;
    }
  } catch (error) {
    dispatch(updateClosed());
    notifyError(dispatch, error);
  } finally {
    void revalidateChangeSetSummary(projectPrefix, changeSetId);
  }
}

/**
 * Cancels an update that stopped for the user's decisions: the answers
 * given so far are forgotten, and the changeset is as it was before.
 */
export async function cancelChangeSetUpdateRound(
  dispatch: AppDispatch,
  projectPrefix: string,
  changeSetId: string,
): Promise<boolean> {
  try {
    await cancelChangeSetUpdate(changeSetId, projectPrefix);
  } catch (error) {
    dispatch(
      addNotification({
        message: i18n.t('changeset.update.cancelFailed', {
          error: errorText(error),
        }),
        type: 'error',
      }),
    );
    return false;
  }
  dispatch(updateClosed());
  dispatch(
    addNotification({
      message: i18n.t('changeset.update.cancelled'),
      type: 'info',
    }),
  );
  void revalidateChangeSetSummary(projectPrefix, changeSetId);
  return true;
}
