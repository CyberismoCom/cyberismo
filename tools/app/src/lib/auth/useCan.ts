// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useParams } from 'react-router';
import type {
  DirectoryAction,
  ProjectAction,
  ProjectList,
} from '@cyberismo/model';
import { useAvailableProjects } from '@/lib/api';
import { getConfig } from '@/lib/utils';
import { useCardWriteAction } from './cardWriteAction';

/** Whether `list` says the user may take `action` in the project `prefix`. */
export function listAllows(
  list: ProjectList | undefined,
  prefix: string,
  action: ProjectAction,
): boolean {
  return (
    list?.projects
      .find((project) => project.prefix === prefix)
      ?.actions.includes(action) ?? false
  );
}

/**
 * Whether the backend's policy lets the user take `action` in a project, as
 * the project list reports it. False while the list loads, and for a
 * project it does not list. A static site may only be read.
 * @param action The action to take.
 * @param prefix The project; the one being viewed when not given.
 */
export function useCan(action: ProjectAction, prefix?: string): boolean {
  const { projectPrefix } = useParams();
  const { data } = useAvailableProjects();
  if (getConfig().staticMode) return action === 'project.read';
  const target = prefix ?? projectPrefix;
  return !!target && listAllows(data, target, action);
}

/**
 * Whether the backend's policy lets the user take `action` outside any one
 * project, such as creating a project. False while the list loads, and on
 * a static site.
 */
export function useCanInDirectory(action: DirectoryAction): boolean {
  const { data } = useAvailableProjects();
  if (getConfig().staticMode) return false;
  return data?.actions.includes(action) ?? false;
}

/**
 * Whether the user may change the cards being shown, with the action
 * `CardWriteActionContext` says they need.
 */
export function useCanWriteCard(): boolean {
  return useCan(useCardWriteAction());
}

/**
 * Whether the user may see and change the instance settings: the server
 * keeps them, and its policy lets the user take 'settings.write'.
 */
export function useCanManageInstanceSettings(): boolean {
  const allowed = useCanInDirectory('settings.write');
  return allowed && !!getConfig().features?.settings;
}
