// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createBrowserRouter, redirect } from 'react-router';
import CardsLayout from './pages/cards/layout';
import CardsPage from './pages/cards/cards';
import CardPage from './pages/cards/card-view';
import Configuration from './pages/configuration/configuration';
import Resource from './pages/configuration/resource';
import General from './pages/configuration/general';
import ResourceOverviewPage from './pages/configuration/resource-overview';
import Layout from './pages/layout';
import ConfigLayout from './pages/configuration/layout';
import NotFoundPage from './pages/not-found';
import ProjectNotFoundPage from './pages/project-not-found';
import ProjectSelectionPage from './pages/ProjectSelectionPage';
import SearchPage from './pages/search/search';
import { store } from './lib/store.js';
import {
  selectProjectPrefix,
  setProjectPrefix,
  addRecentProject,
  selectLastPathByPrefix,
  projectEntryPath,
} from './lib/slices/project.js';
import { PROJECT_NOT_FOUND_ROUTE_ID } from './lib/constants.js';
import { fetchAvailableProjects } from './lib/projectUtils.js';
import type { ProjectListing } from '@cyberismo/model';
import { getConfig } from './lib/utils.js';

// Resolve which project to use: try the given prefix first, then persisted, then first available
async function resolveProject(urlPrefix?: string) {
  const projects = await fetchAvailableProjects().catch(
    () => [] as ProjectListing[],
  );
  const prefixes = projects.map((p) => p.prefix);
  const lastActive = selectProjectPrefix(store.getState());

  // If there's only one project, use it directly without requiring user selection
  const fallbackPrefix = prefixes.length === 1 ? prefixes[0] : undefined;

  const configDefault = getConfig().defaultProject;
  const candidates = [urlPrefix, configDefault, lastActive, fallbackPrefix];
  const prefix = candidates.find((c) => c && prefixes.includes(c));

  if (prefix) {
    store.dispatch(setProjectPrefix(prefix));
    store.dispatch(addRecentProject(prefix));
  }

  return { prefix, projects };
}

// wrap all the routes in a cards layout
export function createAppRouter() {
  return createBrowserRouter([
    {
      path: '/',
      loader: async () => {
        const { prefix } = await resolveProject();
        if (prefix) {
          return redirect(
            projectEntryPath(prefix, selectLastPathByPrefix(store.getState())),
          );
        }
        // No prefix resolved — show project selection page
        return null;
      },
      Component: ProjectSelectionPage,
    },
    {
      path: '/projects/:projectPrefix',
      Component: Layout,
      ErrorBoundary: ProjectNotFoundPage,
      loader: async ({ params }) => {
        const { prefix } = await resolveProject(params.projectPrefix);
        if (prefix === params.projectPrefix) return null;
        throw new Response('Project not found', { status: 404 });
      },
      // The search page keeps its words and filters in the query string;
      // changing them does not check the project again.
      shouldRevalidate: ({ currentUrl, nextUrl, defaultShouldRevalidate }) =>
        currentUrl.pathname === nextUrl.pathname &&
        nextUrl.pathname.endsWith('/search')
          ? false
          : defaultShouldRevalidate,
      children: [
        {
          index: true,
          loader: ({ params }) =>
            redirect(
              projectEntryPath(
                params.projectPrefix!,
                selectLastPathByPrefix(store.getState()),
              ),
            ),
        },
        {
          Component: CardsLayout,
          children: [
            {
              path: 'cards.html',
              loader: () => redirect('cards'),
            },
            {
              path: 'cards',
              Component: CardsPage,
            },
            {
              path: 'cards/:key.html',
              loader: ({ params }) => {
                return redirect(
                  `/projects/${params.projectPrefix}/cards/${params.key}`,
                );
              },
            },
            {
              path: 'cards/:key',
              Component: CardPage,
            },
          ],
        },
        {
          path: 'search',
          Component: SearchPage,
        },
        {
          Component: ConfigLayout,
          children: [
            {
              path: 'configuration/',
              Component: Configuration,
            },
            {
              path: 'configuration/general',
              Component: General,
            },
            {
              path: 'configuration/:resourceType',
              Component: ResourceOverviewPage,
            },
            {
              path: 'configuration/:module/:type/:resource',
              Component: Resource,
            },
            {
              path: 'configuration/:module/:type/:resource/:file',
              Component: Resource,
            },
          ],
        },
        {
          id: PROJECT_NOT_FOUND_ROUTE_ID,
          path: '*',
          Component: NotFoundPage,
        },
      ],
    },
    {
      // Catch legacy URLs without /projects/ prefix (e.g. /cards/KEY, /configuration/...)
      path: '*',
      loader: async ({ request }) => {
        const active = selectProjectPrefix(store.getState());
        const prefix = active ?? (await resolveProject()).prefix;
        const url = new URL(request.url);
        if (prefix) {
          return redirect(`/projects/${prefix}${url.pathname}`);
        }
        return redirect('/');
      },
    },
  ]);
}
