// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mutate, type Cache, type SWRConfiguration } from 'swr';
import i18n from 'i18next';
import type { ErrorCode } from '@cyberismo/model';
import { getConfig } from './utils';
import { store } from './store';
import { setSessionExpired } from './slices/session';
import { addNotification, removeNotification } from './slices/notifications';

/**
 * Resolves the project prefix from the URL if not explicitly provided.
 */
function resolveProjectPrefix(projectPrefix?: string): string {
  if (projectPrefix) return projectPrefix;
  const match = window.location.pathname.match(/\/projects\/([^/]+)/);
  if (!match) throw new Error('No project prefix found in URL');
  return decodeURIComponent(match[1]);
}

/** Global API paths that are not project-scoped. */
export const globalApiPaths = {
  config: () => '/api/config',
  projects: () => '/api/projects',
  createProject: () => '/api/projects',
  cloneProject: () => '/api/projects/clone',
  user: () => '/api/auth/me',
  publicKey: () => '/api/public-key',
  settings: () => '/api/settings',
  projectSettings: (prefix: string) =>
    `/api/settings/projects/${encodeURIComponent(prefix)}`,
  notices: (project?: string) =>
    project
      ? `/api/projects/${encodeURIComponent(project)}/notices`
      : '/api/notices',
};

/**
 * Returns project-scoped API paths for the given project.
 * If `projectPrefix` is omitted, it is resolved from `window.location.pathname`.
 */
export function projectApiPaths(projectPrefix?: string) {
  const base = `/api/projects/${encodeURIComponent(resolveProjectPrefix(projectPrefix))}`;
  return {
    cards: () => `${base}/cards`,
    card: (key: string) => `${base}/cards/${encodeURIComponent(key)}`,
    cardContent: (key: string) =>
      `${base}/cards/${encodeURIComponent(key)}/content`,
    cardSource: (key: string) =>
      `${base}/cards/${encodeURIComponent(key)}/source`,
    cardAction: (key: string) =>
      `${base}/cards/${encodeURIComponent(key)}/action`,
    calculations: () => `${base}/calculations`,
    calculation: (name: string) => `${base}/calculations/${name}`,
    cardTypes: () => `${base}/cardTypes`,
    cardTypeFieldVisibility: (cardTypeName: string) =>
      `${base}/cardTypes/${encodeURIComponent(cardTypeName)}/field-visibility`,
    connectors: () => `${base}/connectors`,
    fieldTypes: () => `${base}/fieldTypes`,
    graphModels: () => `${base}/graphModels`,
    graphViews: () => `${base}/graphViews`,
    linkCandidates: () => `${base}/linkCandidates`,
    logicPrograms: (resourceName: string) =>
      `${base}/logicPrograms/${resourceName}`,
    cardType: (cardType: string) => `${base}/cardTypes?name=${cardType}`,
    templates: () => `${base}/templates`,
    templateCard: () => `${base}/templates/card`,
    templateTree: () => `${base}/templates/tree`,
    attachment: (cardKey: string, attachment: string) =>
      `${base}/cards/${cardKey}/a/${encodeURIComponent(attachment)}`,
    cardImages: (cardKey: string) => `${base}/cards/${cardKey}/a`,
    cardAttachments: (cardKey: string) =>
      `${base}/cards/${cardKey}/attachments`,
    cardAttachment: (cardKey: string, filename: string) =>
      `${base}/cards/${cardKey}/attachments/${encodeURIComponent(filename)}`,
    cardFields: (cardKey: string) => `${base}/cards/${cardKey}/fields`,
    cardTransition: (cardKey: string) => `${base}/cards/${cardKey}/transition`,
    cardMove: (cardKey: string) => `${base}/cards/${cardKey}/move`,
    cardLinks: (cardKey: string) => `${base}/cards/${cardKey}/links`,
    cardParse: (cardKey: string) => `${base}/cards/${cardKey}/parse`,
    linkTypes: () => `${base}/linkTypes`,
    reports: () => `${base}/reports`,
    skills: () => `${base}/skills`,
    skillPreview: (resourceName: string) =>
      `${base}/resources/${resourceName}/preview`,
    workflows: () => `${base}/workflows`,
    resources: (type: string) => `${base}/resources/${type}`,
    resourceTree: () => `${base}/resources/tree`,
    resource: (resourceName: string) => `${base}/resources/${resourceName}`,
    resourceOperation: (resourceName: string) =>
      `${base}/resources/${resourceName}/operation`,
    tree: () => `${base}/tree`,
    labels: () => `${base}/labels`,
    validateResource: (resourceName: string) =>
      `${base}/resources/${resourceName}/validate`,
    project: () => `${base}/project`,
    projectPrefix: () => `${base}/project/prefix`,
    projectClean: () => `${base}/project/clean`,
    projectModulesUpdate: () => `${base}/project/modules/update`,
    projectModulesUpdatePlan: () => `${base}/project/modules/update-plan`,
    projectModuleUpdate: (module: string) =>
      `${base}/project/modules/${encodeURIComponent(module)}/update`,
    projectModuleDelete: (module: string) =>
      `${base}/project/modules/${encodeURIComponent(module)}`,
    projectModulesAdd: () => `${base}/project/modules`,
    // URLSearchParams would encode ' ' as '+' and '~' as %7E.
    projectModuleVersions: (
      target: { module: string } | { source: string },
    ) => {
      const [key, value] =
        'module' in target
          ? ['module', target.module]
          : ['source', target.source];
      return `${base}/project/modules/versions?${key}=${encodeURIComponent(value)}`;
    },
    projectModulesImportable: () => `${base}/project/modules/importable`,
    projectHubs: () => `${base}/project/hubs`,
    projectHubDelete: (location: string) =>
      `${base}/project/hubs?location=${encodeURIComponent(location)}`,
    projectHubsFetch: () => `${base}/project/hubs/fetch`,
    events: () => `${base}/events`,
    presence: () => `${base}/events/presence`,
    exportCard: () => `${base}/cards/export-pdf`,
    workflowGraph: (resourceName: string, cardKey?: string) =>
      `${base}/resources/${resourceName}/graph${cardKey ? `?card=${encodeURIComponent(cardKey)}` : ''}`,
  };
}

export class ApiCallError extends Error {
  public reason: string;
  /**
   * @param response The error response.
   * @param reason The error message of the body, or its text.
   * @param details The details of a JSON error body, if it has them.
   * @param code The code of a JSON error body, if it has one.
   */
  constructor(
    public response: Response,
    reason?: string,
    public details?: Record<string, unknown>,
    public code?: ErrorCode,
  ) {
    super(
      reason ?? `Api call failed: ${response.status} ${response.statusText}`,
    );
    this.reason = reason || 'unknown';
  }
}

/**
 * The failure a view should show in its place: the first load failed, or the
 * resource is gone (404). A failed refresh leaves the last data on screen,
 * along with any unsaved edits over it; SWR retries on its own.
 */
export function loadError<E>(error: E, hasData: boolean): E | undefined {
  if (!hasData) return error;
  return error instanceof ApiCallError && error.response.status === 404
    ? error
    : undefined;
}

export async function createApiCallError(
  response: Response,
): Promise<ApiCallError> {
  // If the response is a text, return the text as the reason
  // Otherwise, it should be in json format, where the reason is the 'error' field
  const text = await response.text();
  try {
    const json = JSON.parse(text);
    return new ApiCallError(response, json.error, json.details, json.code);
  } catch {
    return new ApiCallError(response, text);
  }
}

type CallApiOptions = { responseType?: 'json' | 'blob' };

async function handleResponse<T>(
  response: Response,
  responseType: 'json' | 'blob' = 'json',
): Promise<T> {
  if (!response.ok) {
    if (response.status === 401) {
      store.dispatch(setSessionExpired());
      // Block further processing so components stay in loading state
      // instead of showing error screens
      return new Promise<T>(() => {});
    }
    const error = await createApiCallError(response);
    // The policy refused an action, which its details name: what the user
    // may do changed since the project list was loaded, e.g. a freeze.
    // Reload it, so the app stops offering what is refused. The project's
    // own rules refuse with the same code, giving reasons instead.
    if (
      error.code === 'permission-denied' &&
      typeof error.details?.action === 'string'
    ) {
      void mutate(globalApiPaths.projects());
    }
    throw error;
  }
  if (response.status === 204) return null as unknown as T; // no content, return null
  if (responseType === 'blob') return response.blob() as unknown as Promise<T>;
  return response.json();
}

// used to call api with fetch
export async function callApi<T>(
  url: string,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH',
  // Below is disabled as JSON stringify also accepts any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body?: any,
  options?: CallApiOptions,
): Promise<T> {
  if (getConfig().staticMode && method !== 'GET') {
    throw new Error('Export mode is enabled, only GET requests are allowed');
  }
  const requestOpts: RequestInit = {
    method,
  };

  if (body) {
    // if body is file, don't stringify it
    if (body instanceof FormData) {
      requestOpts.body = body;
    } else {
      requestOpts.body = JSON.stringify(body);
      requestOpts.headers = {
        'Content-Type': 'application/json',
      };
    }
  }

  return handleResponse(
    await fetch(`${url}${getConfig().staticMode ? '.json' : ''}`, requestOpts),
    options?.responseType,
  );
}

// default fetcher for swr
export const fetcher = async function (...args: Parameters<typeof fetch>) {
  return handleResponse(await fetch(...args));
};

// One notice per outage: every mounted key fails at once and each retries, so
// later failures add nothing, and any answer from the backend ends the outage.
let staleNotice: string | null = null;

function refreshFailed(error: unknown, key: string, cache: Cache) {
  const hasData = cache.get(key)?.data !== undefined;
  // Without data, or once the resource is gone, the view shows the error.
  if (staleNotice || loadError(error, hasData)) return;
  staleNotice = store.dispatch(
    addNotification({
      message: i18n.t('refreshFailed'),
      type: 'warning',
      disableAutoClose: true,
    }),
  ).payload.id;
}

function refreshSucceeded() {
  if (!staleNotice) return;
  store.dispatch(removeNotification(staleNotice));
  staleNotice = null;
}

// used to configure swr on a global level
export function getSwrConfig(): SWRConfiguration {
  return {
    // SWR hands the callbacks its full configuration, cache included.
    onError: (error, key, config) =>
      refreshFailed(error, key, (config as unknown as { cache: Cache }).cache),
    onSuccess: refreshSucceeded,
    fetcher: getConfig().staticMode
      ? async function (...args: Parameters<typeof fetch>) {
          if (typeof args[0] === 'string') {
            args[0] = `${args[0]}.json`;
          }
          return fetcher(...args);
        }
      : fetcher,
  };
}
