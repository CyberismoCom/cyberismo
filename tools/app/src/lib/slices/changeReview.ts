// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

/**
 * How the user reviews each changeset in the project view: whether it
 * highlights the changes, and whether the panel of all changes is open.
 * Both are kept for each changeset, by `prefix/id`, between sessions.
 */
export interface ChangeReviewState {
  highlight: Record<string, boolean>;
  panelOpen: Record<string, boolean>;
}

export const initialState: ChangeReviewState = {
  highlight: {},
  panelOpen: {},
};

type Target = { projectPrefix: string; changeSetId: string };

/** The key of a changeset in the state. */
export const changeReviewKey = ({ projectPrefix, changeSetId }: Target) =>
  `${projectPrefix}/${changeSetId}`;

export const changeReviewSlice = createSlice({
  name: 'changeReview',
  initialState,
  reducers: {
    highlightSet(state, action: PayloadAction<Target & { on: boolean }>) {
      state.highlight[changeReviewKey(action.payload)] = action.payload.on;
    },
    /** Opens or closes the panel; opening it highlights the changes too. */
    panelSet(state, action: PayloadAction<Target & { open: boolean }>) {
      const key = changeReviewKey(action.payload);
      state.panelOpen[key] = action.payload.open;
      if (action.payload.open) state.highlight[key] = true;
    },
  },
});

export const { highlightSet, panelSet } = changeReviewSlice.actions;

export default changeReviewSlice.reducer;
