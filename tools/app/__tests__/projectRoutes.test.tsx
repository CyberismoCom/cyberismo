// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'react-redux';
import { RouterProvider } from 'react-router';
import type { ProjectListing } from '@cyberismo/model';
import '@/lib/i18n';
import t from '@/locales/en/translation.json';

const fetchAvailableProjects = vi.fn<() => Promise<ProjectListing[]>>();

vi.mock('@/lib/projectUtils', () => ({
  fetchAvailableProjects: () => fetchAvailableProjects(),
}));

import { createAppRouter } from '@/routes';
import { store } from '@/lib/store';
import { ApiCallError } from '@/lib/swr';

function openProject(prefix: string) {
  window.history.pushState({}, '', `/projects/${prefix}/cards`);
  render(
    <Provider store={store}>
      <RouterProvider router={createAppRouter()} />
    </Provider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  fetchAvailableProjects.mockReset();
});

describe('a project route that fails to load', () => {
  it('says the project is not found when it is not in the list', async () => {
    fetchAvailableProjects.mockResolvedValue([]);

    openProject('nope');

    expect(
      await screen.findByText(t.projectNotFound.title),
    ).toBeInTheDocument();
    expect(screen.queryByText(t.pageError.title)).not.toBeInTheDocument();
  });

  it('shows a generic error when the projects cannot be listed', async () => {
    // The router logs the error it catches; keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchAvailableProjects.mockRejectedValue(
      new ApiCallError(
        new Response('{}', { status: 500 }),
        'Internal Server Error',
      ),
    );

    openProject('abc');

    expect(await screen.findByText(t.pageError.title)).toBeInTheDocument();
    expect(screen.queryByText(t.projectNotFound.title)).not.toBeInTheDocument();
  });
});
