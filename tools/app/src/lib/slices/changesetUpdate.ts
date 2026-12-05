// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { StopChoice, StopQuestion, UpdateResult } from '@cyberismo/model';
import type { StopDecisions } from '../api/changesets';

/** What an update that completed reports. */
export type UpdateReport = Extract<UpdateResult, { status: 'updated' }>;

/** A report of an update, and when the update completed. */
export interface ReportEntry {
  report: UpdateReport;
  /** ISO 8601 time. */
  at: string;
}

/**
 * An update that the user started and follows here: it runs, it stopped
 * for the user's decisions, or it completed and shows its report.
 */
export interface UpdateSession {
  projectPrefix: string;
  changeSetId: string;
  phase: 'running' | 'stopped' | 'report';
  /** The user hid the dialog while the update runs. */
  hidden: boolean;
  /** The questions of the round the update stopped at. */
  questions: StopQuestion[];
  /** The answers given in the round so far, by question id. */
  answers: StopDecisions;
  report?: ReportEntry;
}

// The session lives in the store rather than in the page that started it:
// the user can hide the dialog and go to another page while it runs.
export interface ChangesetUpdateState {
  session: UpdateSession | null;
  /**
   * The report of the last update of each changeset, by `prefix/id`, until
   * the user closes it on the review page.
   */
  reports: Record<string, ReportEntry>;
}

export const initialState: ChangesetUpdateState = {
  session: null,
  reports: {},
};

/** The key of a changeset in `reports`. */
export const reportKey = (projectPrefix: string, changeSetId: string) =>
  `${projectPrefix}/${changeSetId}`;

export const changesetUpdateSlice = createSlice({
  name: 'changesetUpdate',
  initialState,
  reducers: {
    /** An update starts, or goes on with the answers of a round. */
    updateRunning(
      state,
      action: PayloadAction<{ projectPrefix: string; changeSetId: string }>,
    ) {
      const { projectPrefix, changeSetId } = action.payload;
      const same =
        state.session?.projectPrefix === projectPrefix &&
        state.session.changeSetId === changeSetId;
      state.session = {
        projectPrefix,
        changeSetId,
        phase: 'running',
        hidden: same ? state.session!.hidden : false,
        questions: [],
        answers: {},
      };
    },
    /** The update stopped: the user decides on its questions. */
    updateStopped(state, action: PayloadAction<StopQuestion[]>) {
      if (!state.session) return;
      state.session.phase = 'stopped';
      state.session.hidden = false;
      state.session.questions = action.payload;
      state.session.answers = {};
    },
    /** The user answered one question of the round. */
    questionAnswered(
      state,
      action: PayloadAction<{ id: string; choice: StopChoice }>,
    ) {
      if (state.session?.phase !== 'stopped') return;
      state.session.answers[action.payload.id] = action.payload.choice;
    },
    /** The update completed: its report shows. */
    updateCompleted(state, action: PayloadAction<ReportEntry>) {
      if (!state.session) return;
      const { projectPrefix, changeSetId } = state.session;
      state.session.phase = 'report';
      state.session.hidden = false;
      state.session.questions = [];
      state.session.answers = {};
      state.session.report = action.payload;
      state.reports[reportKey(projectPrefix, changeSetId)] = action.payload;
    },
    /** The update ended without a report, or the user closed the dialog. */
    updateClosed(state) {
      state.session = null;
    },
    /** The user hid the dialog of a running update. */
    updateHidden(state) {
      if (state.session?.phase === 'running') state.session.hidden = true;
    },
    /** The user opened the dialog of a running update again. */
    updateShown(state) {
      if (state.session) state.session.hidden = false;
    },
    /** The user opened the report of the last update again. */
    reportShown(
      state,
      action: PayloadAction<{ projectPrefix: string; changeSetId: string }>,
    ) {
      const { projectPrefix, changeSetId } = action.payload;
      const report = state.reports[reportKey(projectPrefix, changeSetId)];
      if (!report || state.session) return;
      state.session = {
        projectPrefix,
        changeSetId,
        phase: 'report',
        hidden: false,
        questions: [],
        answers: {},
        report,
      };
    },
    /** The user closed the report on the review page. */
    reportDismissed(
      state,
      action: PayloadAction<{ projectPrefix: string; changeSetId: string }>,
    ) {
      const { projectPrefix, changeSetId } = action.payload;
      delete state.reports[reportKey(projectPrefix, changeSetId)];
    },
  },
});

export const {
  updateRunning,
  updateStopped,
  questionAnswered,
  updateCompleted,
  updateClosed,
  updateHidden,
  updateShown,
  reportShown,
  reportDismissed,
} = changesetUpdateSlice.actions;

export default changesetUpdateSlice.reducer;
