// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { vi, type Mock } from 'vitest';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { SWRConfig } from 'swr';
import { initConfig } from '@/lib/utils';
import { ProjectEventsProvider } from '@/lib/contexts/ProjectEventsProvider';
import rootReducer from '@/lib/slices';

/**
 * An EventSource that the test drives: each one opened is kept in
 * `instances`, and `emit` sends it an event. Stub it in with
 * `vi.stubGlobal('EventSource', FakeEventSource)`.
 */
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  readyState: number = FakeEventSource.OPEN;
  close = vi.fn(() => {
    this.readyState = FakeEventSource.CLOSED;
  });
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent);
    }
  }
}

/**
 * Loads the app config through the real initConfig, then puts `fetchMock`
 * in place of fetch.
 */
export async function loadConfig(staticMode: boolean, fetchMock: Mock) {
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ staticMode })),
  );
  await initConfig();
  vi.stubGlobal('fetch', fetchMock);
}

/**
 * A wrapper with a store, SWR reading through `fetcher` without dedupe, and
 * the events of a project or of one of its changesets.
 */
export function eventsWrapper(
  fetcher: (key: string) => unknown,
  provider: {
    projectPrefix?: string;
    changeSetId?: string;
    enabled?: boolean;
  } = { projectPrefix: 'TST' },
) {
  const store = configureStore({ reducer: rootReducer });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <SWRConfig value={{ fetcher, dedupingInterval: 0 }}>
        <ProjectEventsProvider {...provider}>{children}</ProjectEventsProvider>
      </SWRConfig>
    </Provider>
  );
  return { store, wrapper };
}
