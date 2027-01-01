// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import useSWR, { mutate } from 'swr';
import { globalApiPaths, callApi } from '../swr';
import type {
  CloneProjectResult,
  ProjectList,
  Warning,
} from '@cyberismo/model';
import { useUpdating } from '../hooks';

/** The projects the user may read, with what the user may do in each. */
export const useAvailableProjects = () =>
  useSWR<ProjectList>(globalApiPaths.projects());

export interface CreateProjectParams {
  name: string;
  prefix: string;
  category?: string;
  description?: string;
}

export interface CloneProjectParams {
  url: string;
}

export const useProjectMutations = () => {
  const { call, isUpdating } = useUpdating(globalApiPaths.projects());
  const mutations = {
    isUpdating: (action?: string) => isUpdating(action),
    createProject: (params: CreateProjectParams) =>
      call(() => createProject(params), 'create-project'),
    cloneProject: (params: CloneProjectParams) =>
      call(() => cloneProject(params), 'clone-project'),
  };
  return mutations;
};

// A created project's prefix, and what its creation could not do.
export interface CreatedProject {
  prefix: string;
  warnings: Warning[];
}

export const createProject = async (
  params: CreateProjectParams,
): Promise<CreatedProject> => {
  const result = await callApi<CreatedProject>(
    globalApiPaths.createProject(),
    'POST',
    params,
  );
  await mutate(globalApiPaths.projects());
  return result;
};

export const cloneProject = async (
  params: CloneProjectParams,
): Promise<CloneProjectResult> => {
  const result = await callApi<CloneProjectResult>(
    globalApiPaths.cloneProject(),
    'POST',
    params,
  );
  await mutate(globalApiPaths.projects());
  return result;
};
