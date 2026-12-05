// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { combineReducers } from '@reduxjs/toolkit';
import { persistReducer } from 'redux-persist';
import sessionStorage from 'redux-persist/es/storage/session';
import recentlyViewed from './recentlyViewed';
import notifications from './notifications';
import swr from './swr';
import page from './pageState';
import card from './card';
import session from './session';
import project from './project';
import cleanPrompt from './cleanPrompt';
import changesetUpdate from './changesetUpdate';
import changeReview from './changeReview';

const rootReducer = combineReducers({
  recentlyViewed,
  notifications,
  swr,
  page,
  card,
  session,
  project,
  cleanPrompt,
  // The report of the last update of a changeset stays one click away on
  // its review page until the user closes it, also after a reload in the
  // same tab. The rest of an update follows the backend, and is not kept.
  changesetUpdate: persistReducer(
    { key: 'changesetUpdate', storage: sessionStorage, whitelist: ['reports'] },
    changesetUpdate,
  ),
  changeReview,
});

export default rootReducer;
