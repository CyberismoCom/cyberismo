// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { configureStore } from '@reduxjs/toolkit';
import rootReducer from './slices';
import {
  persistStore,
  persistReducer,
  FLUSH,
  REHYDRATE,
  PAUSE,
  PERSIST,
  PURGE,
  REGISTER,
} from 'redux-persist';
import storage from 'redux-persist/es/storage';

const persistConfig = {
  key: 'root',
  storage,
  // Transient UI state is not persisted: rehydrating it would replay a prompt or
  // a notification on a later visit, detached from the edit that raised it.
  blacklist: [
    'notifications',
    'cleanPrompt',
    'swr',
    'page',
    'card',
    'session',
    'changesetUpdate',
  ],
};

const persistedReducer = persistReducer(persistConfig, rootReducer);

function createStore() {
  const store = configureStore({
    reducer: persistedReducer,
    devTools: process.env.NODE_ENV !== 'production',
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: {
          ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
        },
      }),
  });
  return { store, persistor: persistStore(store) };
}

const { store, persistor } = createStore();

export { store, persistor };

export type AppStore = typeof store;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
