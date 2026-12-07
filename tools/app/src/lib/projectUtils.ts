// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ProjectList, ProjectListing } from '@cyberismo/model';
import { getSwrConfig, globalApiPaths } from './swr.js';

/**
 * Fetch the list of available projects from the backend.
 */
export async function fetchAvailableProjects(): Promise<ProjectListing[]> {
  const { fetcher } = getSwrConfig();
  const response = (await fetcher!(globalApiPaths.projects())) as ProjectList;
  return response?.projects ?? [];
}
