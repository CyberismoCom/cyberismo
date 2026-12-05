// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Cache, SWRConfiguration } from 'swr';
import { mutate } from 'swr';
import i18n from 'i18next';
import { getConfig } from './utils';
import { store } from './store';
import { setSessionExpired } from './slices/session';
import { addNotification, removeNotification } from './slices/notifications';
import { ERROR_CODES, type ErrorCode } from '@cyberismo/model';
import {
  scopeApiBase,
  scopeFromPath,
  splitScopePath,
  type Scope,
} from './changesetScope';

/**
 * Resolves the scope to read and write in. The project prefix comes from
 * the URL if not given. The changeset comes from the URL too, when the URL
 * is in the same project, unless `changeSetId` names one, or is null for
 * the project itself.
 */
export function resolveScope(
  projectPrefix?: string,
  changeSetId?: string | null,
): Scope {
  const current = scopeFromPath(window.location.pathname);
  const prefix = projectPrefix || current?.projectPrefix;
  if (!prefix) throw new Error('No project prefix found in URL');
  const id =
    changeSetId === undefined
      ? current?.projectPrefix === prefix
        ? current.changeSetId
        : undefined
      : (changeSetId ?? undefined);
  return { projectPrefix: prefix, ...(id && { changeSetId: id }) };
}

/** Global API paths that are not project-scoped. */
export const globalApiPaths = {
  config: () => '/api/config',
  projects: () => '/api/projects',
  createProject: () => '/api/projects',
  cloneProject: () => '/api/projects/clone',
  user: () => '/api/auth/me',
  publicKey: () => '/api/public-key',
};

/**
 * Returns project-scoped API paths for the given project: inside a
 * changeset, the same paths under the changeset's mount, so that the cache
 * keys of a changeset and of its project never meet.
 * If `projectPrefix` is omitted, it is resolved from `window.location.pathname`.
 * @param changeSetId The changeset to read and write in, or null for the
 *   project; by default, the one the URL is in.
 */
export function projectApiPaths(
  projectPrefix?: string,
  changeSetId?: string | null,
) {
  const base = scopeApiBase(resolveScope(projectPrefix, changeSetId));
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

/**
 * Paths of the changesets of a project: the routes that start, list and
 * manage them, apart from the project routes that each serves under its
 * mount (see projectApiPaths).
 * If `projectPrefix` is omitted, it is resolved from `window.location.pathname`.
 */
export function changeSetApiPaths(projectPrefix?: string) {
  const base = `${scopeApiBase(resolveScope(projectPrefix, null))}/changesets`;
  const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
  const change = (id: string, cardKey: string) =>
    `${one(id)}/changes/${encodeURIComponent(cardKey)}`;
  return {
    list: (includeClosed = false) =>
      includeClosed ? `${base}?includeClosed=true` : base,
    active: () => `${base}/active`,
    one,
    update: (id: string) => `${one(id)}/update`,
    cancelUpdate: (id: string) => `${one(id)}/update/cancel`,
    dropUnrecorded: (id: string) => `${one(id)}/drop-unrecorded`,
    recoveredEdits: (id: string) => `${one(id)}/recovered-edits`,
    merge: (id: string) => `${one(id)}/merge`,
    mergeCheck: (id: string) => `${one(id)}/merge-check`,
    changes: (id: string) => `${one(id)}/changes`,
    change,
    changeAttachment: (id: string, cardKey: string, oid: string) =>
      `${change(id, cardKey)}/attachments/${encodeURIComponent(oid)}`,
    reviewed: (id: string, cardKey: string) =>
      `${change(id, cardKey)}/reviewed`,
    revertPlan: (id: string, cardKey: string) =>
      `${change(id, cardKey)}/revert-plan`,
    revert: (id: string, cardKey: string) => `${change(id, cardKey)}/revert`,
  };
}

/**
 * The changeset that an API path or cache key is below, with the rest of
 * the path after its id, without the leading slash, such as
 * `merge-check` or `cards/KEY`. Undefined for any other key, and for the
 * user's active changeset, which is not one changeset.
 */
export function changeSetOfKey(
  key: unknown,
): { projectPrefix: string; id: string; rest: string } | undefined {
  if (typeof key !== 'string' || !key.startsWith('/api/')) return undefined;
  const split = splitScopePath(key.slice('/api'.length));
  const id = split?.scope.changeSetId;
  if (!split || !id || id === 'active') return undefined;
  return {
    projectPrefix: split.scope.projectPrefix,
    id,
    rest: split.rest.replace(/^\//, ''),
  };
}

// The first part of the rest of a changeset's key: '' for the changeset
// itself.
const sectionOf = (rest: string) => rest.split(/[/?]/)[0];

// The paths below a changeset's id that manage it; every other path below
// it is a project route served in the changeset.
const CHANGESET_ROUTES = new Set([
  'changes',
  'merge',
  'merge-check',
  'update',
  'drop-unrecorded',
  'recovered-edits',
]);

/**
 * Whether `key` is a cache key of the changeset `id` itself: the
 * changeset, its changes and card diffs, and its merge check, but not the
 * project routes served in it.
 */
export function isChangeSetSummaryKey(
  key: unknown,
  projectPrefix: string,
  id: string,
): boolean {
  const of = changeSetOfKey(key);
  if (!of || of.projectPrefix !== projectPrefix || of.id !== id) return false;
  const section = sectionOf(of.rest);
  return section === '' || CHANGESET_ROUTES.has(section);
}

/** Whether `key` is a cache key of the list of a project's changesets. */
export function isChangeSetListKey(
  key: unknown,
  projectPrefix: string,
): boolean {
  if (typeof key !== 'string') return false;
  const list = changeSetApiPaths(projectPrefix).list();
  return key === list || key.startsWith(`${list}?`);
}

/**
 * Reads again what a changeset's summary shows, such as the count of its
 * changes and whether it can be merged, and the list of changesets.
 */
export function revalidateChangeSetSummary(projectPrefix: string, id: string) {
  return mutate(
    (key) =>
      isChangeSetSummaryKey(key, projectPrefix, id) ||
      isChangeSetListKey(key, projectPrefix),
  );
}

// Writes below a changeset that its summary does not follow here: the
// events of its stream, and its cards, whose changes the stream tells.
const NOT_FOLLOWED_WRITES = new Set(['events', 'cards']);

// A write that a changeset's mount or one of its routes answered changed
// what the changeset holds, or its review: its summary is read again.
function afterWrite(url: string) {
  const of = changeSetOfKey(url);
  if (!of || NOT_FOLLOWED_WRITES.has(sectionOf(of.rest))) return;
  void revalidateChangeSetSummary(of.projectPrefix, of.id);
}

export class ApiCallError extends Error {
  public reason: string;
  /**
   * @param response The error response.
   * @param reason The error message of the body, or its text.
   * @param details The details of a JSON error body, if it has them.
   * @param code The error code of a JSON error body, if it has one.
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
 * Whether a write was refused because what it was based on changed, or
 * because the state does not allow it (409 with the code `conflict`).
 */
export function isConflict(error: unknown): boolean {
  return (
    error instanceof ApiCallError &&
    error.response.status === 409 &&
    error.code === 'conflict'
  );
}

/**
 * Whether an error says that something else holds the changeset now, such
 * as an update or a merge (409 `changeset-busy`).
 */
export function isChangeSetBusy(error: unknown): boolean {
  return (
    error instanceof ApiCallError &&
    error.response.status === 409 &&
    error.code === 'changeset-busy'
  );
}

/**
 * Whether an error says that the changeset of the resource was merged or
 * discarded (410 `changeset-closed`). Reading it again cannot bring it back.
 */
function isChangeSetClosed(error: unknown): boolean {
  return (
    error instanceof ApiCallError &&
    error.response.status === 410 &&
    error.code === 'changeset-closed'
  );
}

/**
 * Whether an error says that the resource is gone: it does not exist (404),
 * or its changeset was merged or discarded (see isChangeSetClosed).
 */
function isGone(error: unknown): boolean {
  return (
    isChangeSetClosed(error) ||
    (error instanceof ApiCallError && error.response.status === 404)
  );
}

/**
 * The failure a view should show in its place: the first load failed, or the
 * resource is gone (see isGone). A failed refresh leaves the last data on
 * screen, along with any unsaved edits over it; SWR retries on its own.
 */
export function loadError<E>(error: E, hasData: boolean): E | undefined {
  if (!hasData) return error;
  return isGone(error) ? error : undefined;
}

export async function createApiCallError(
  response: Response,
): Promise<ApiCallError> {
  // If the response is a text, return the text as the reason
  // Otherwise, it should be in json format, where the reason is the 'error' field
  const text = await response.text();
  try {
    const json = JSON.parse(text);
    const code = (ERROR_CODES as readonly unknown[]).includes(json.code)
      ? (json.code as ErrorCode)
      : undefined;
    return new ApiCallError(response, json.error, json.details, code);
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
    throw await createApiCallError(response);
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

  const result = await handleResponse<T>(
    await fetch(`${url}${getConfig().staticMode ? '.json' : ''}`, requestOpts),
    options?.responseType,
  );
  if (method !== 'GET') afterWrite(url);
  return result;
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
    // A resource of a closed changeset stays gone.
    shouldRetryOnError: (error) => !isChangeSetClosed(error),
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
