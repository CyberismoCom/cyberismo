// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import useSWR, { mutate, type SWRConfiguration, type SWRResponse } from 'swr';
import type {
  CardDiff,
  QueryResult,
  ChangeList,
  ChangeSetInfo,
  ChangeSetLifecycleAction,
  MergeCheck,
  MergeResult,
  RevertPlan,
  StopChoice,
  UpdateResult,
} from '@cyberismo/model';
import {
  callApi,
  changeSetApiPaths,
  changeSetOfKey,
  isChangeSetListKey,
  isConflict,
  loadError,
  projectApiPaths,
  resolveScope,
  revalidateChangeSetSummary,
} from '../swr';
import { findCard, getConfig } from '../utils';
import {
  cardKeyOfPage,
  pageOfPath,
  pathInScope,
  scopeBasePath,
  splitScopePath,
  type Scope,
} from '../changesetScope';
import type { ChangeSetEvent } from '../contexts/ProjectEventsContext';

/** Answers to the questions of an update or a revert, by question id. */
export type StopDecisions = Record<string, StopChoice>;

// Changesets are not in a static export.
const keyOf = (key: string | null) => (getConfig().staticMode ? null : key);

/** The result of a read, with the failure that a view shows in its place. */
export type ChangeSetRead<T> = SWRResponse<T> & { loadError: unknown };

function withLoadError<T>(result: SWRResponse<T>): ChangeSetRead<T> {
  return Object.assign(result, {
    loadError: loadError(result.error, result.data !== undefined),
  });
}

// The project of the scope: the given one, or the one the URL is in.
const prefixOf = (projectPrefix?: string) =>
  resolveScope(projectPrefix, null).projectPrefix;

/**
 * Whether an error says that the project cannot have changesets, such as a
 * project that is not in a git repository.
 */
export function isChangeSetsUnavailable(error: unknown): boolean {
  return isConflict(error);
}

/** The changesets of the project, oldest first; open ones unless asked. */
export const useChangeSets = (
  options?: SWRConfiguration & { includeClosed?: boolean },
  projectPrefix?: string,
) => {
  const { includeClosed, ...swrOptions } = options ?? {};
  const result = useSWR<ChangeSetInfo[]>(
    keyOf(changeSetApiPaths(projectPrefix).list(includeClosed)),
    {
      // A project that cannot have changesets does not have them later.
      shouldRetryOnError: (error) => !isChangeSetsUnavailable(error),
      ...swrOptions,
    },
  );
  return withLoadError(result);
};

/**
 * Whether the project can have changesets: it is read by a server, not a
 * static export, and the server answers for its changesets. False until
 * that is known.
 */
export function useChangeSetsAvailable(projectPrefix?: string): boolean {
  // In a static export the list is not read, so it stays undefined.
  return useChangeSets(undefined, projectPrefix).data !== undefined;
}

/** One changeset, open or closed; null `id` reads nothing. */
export const useChangeSet = (
  id: string | null | undefined,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<ChangeSetInfo>(
      keyOf(id ? changeSetApiPaths(projectPrefix).one(id) : null),
      options,
    ),
  );

/** The changeset that the user works in, which agents follow, or null. */
export const useActiveChangeSet = (
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<{ changeSet: ChangeSetInfo | null }>(
      keyOf(changeSetApiPaths(projectPrefix).active()),
      options,
    ),
  );

/** What a changeset changes, with the counts that every view shows. */
export const useChangeList = (
  id: string | null | undefined,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<ChangeList>(
      keyOf(id ? changeSetApiPaths(projectPrefix).changes(id) : null),
      options,
    ),
  );

/** One changed card of a changeset, before and after. */
export const useCardDiff = (
  id: string | null | undefined,
  cardKey: string | null | undefined,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<CardDiff>(
      keyOf(
        id && cardKey
          ? changeSetApiPaths(projectPrefix).change(id, cardKey)
          : null,
      ),
      options,
    ),
  );

/** What a merge of the changeset would meet now. */
export const useMergeCheck = (
  id: string | null | undefined,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<MergeCheck>(
      keyOf(id ? changeSetApiPaths(projectPrefix).mergeCheck(id) : null),
      options,
    ),
  );

/** What reverting a card of the changeset would drop. */
export const useRevertPlan = (
  id: string | null | undefined,
  cardKey: string | null | undefined,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  withLoadError(
    useSWR<RevertPlan>(
      keyOf(
        id && cardKey
          ? changeSetApiPaths(projectPrefix).revertPlan(id, cardKey)
          : null,
      ),
      options,
    ),
  );

/** How many changes a review shows: changed cards and configuration. */
export function changeCount(changes: ChangeList | undefined): number {
  return changes ? changes.counts.cards + changes.counts.configuration : 0;
}

function revalidateList(projectPrefix?: string) {
  const prefix = prefixOf(projectPrefix);
  return mutate((key) => isChangeSetListKey(key, prefix));
}

// After the user's active changeset changed: which one it is, and each
// changeset that says whether it is the active one.
function revalidateActive(projectPrefix?: string) {
  const prefix = prefixOf(projectPrefix);
  return mutate((key) => {
    if (isChangeSetListKey(key, prefix)) return true;
    if (key === changeSetApiPaths(prefix).active()) return true;
    const of = changeSetOfKey(key);
    return of?.projectPrefix === prefix && of.rest === '';
  });
}

/**
 * Starts a changeset from the project as it is now.
 * @param activate Also make it the user's active changeset, which agents
 *   follow.
 */
export async function startChangeSet(
  title: string,
  activate = true,
  projectPrefix?: string,
): Promise<ChangeSetInfo> {
  const paths = changeSetApiPaths(projectPrefix);
  const info = await callApi<ChangeSetInfo>(paths.list(), 'POST', {
    title,
    activate,
  });
  void mutate(paths.one(info.id), info, { revalidate: false });
  void revalidateList(projectPrefix);
  if (activate) void mutate(paths.active());
  return info;
}

/** Makes the changeset the user's active one, which agents follow. */
export async function activateChangeSet(id: string, projectPrefix?: string) {
  await callApi(changeSetApiPaths(projectPrefix).active(), 'PUT', { id });
  void revalidateActive(projectPrefix);
}

/** The user works in the project again: agents follow the project. */
export async function deactivateChangeSet(projectPrefix?: string) {
  await callApi(changeSetApiPaths(projectPrefix).active(), 'DELETE');
  void revalidateActive(projectPrefix);
}

/**
 * Updates the changeset with what the project has now. A stop to ask is a
 * result too; call again with the answers to go on.
 */
export async function updateChangeSet(
  id: string,
  decisions?: StopDecisions,
  projectPrefix?: string,
): Promise<UpdateResult> {
  const result = await callApi<UpdateResult>(
    changeSetApiPaths(projectPrefix).update(id),
    'POST',
    decisions ? { decisions } : {},
  );
  if (result.status === 'updated') {
    void revalidateWorkspace(prefixOf(projectPrefix), id);
  }
  return result;
}

/** Cancels an update that stopped to ask, forgetting its answers. */
export async function cancelChangeSetUpdate(
  id: string,
  projectPrefix?: string,
) {
  await callApi(changeSetApiPaths(projectPrefix).cancelUpdate(id), 'POST');
}

/** Drops the changes made to the changeset outside Cyberismo. */
export async function dropUnrecordedEdits(id: string, projectPrefix?: string) {
  await callApi(changeSetApiPaths(projectPrefix).dropUnrecorded(id), 'POST');
  void revalidateWorkspace(prefixOf(projectPrefix), id);
}

/** Drops the edits that a recovery or a stopped update saved. */
export async function dropRecoveredEdits(id: string, projectPrefix?: string) {
  await callApi(changeSetApiPaths(projectPrefix).recoveredEdits(id), 'DELETE');
}

/** Marks a changed card reviewed as it was shown, or takes the mark back. */
export async function markCardReviewed(
  id: string,
  cardKey: string,
  reviewed: { reviewed: true; fingerprint: string } | { reviewed: false },
  projectPrefix?: string,
) {
  await callApi(
    changeSetApiPaths(projectPrefix).reviewed(id, cardKey),
    'PUT',
    reviewed,
  );
}

/** Reverts a card of the changeset as its plan says. */
export async function revertCard(
  id: string,
  cardKey: string,
  planId: string,
  decisions?: StopDecisions,
  projectPrefix?: string,
): Promise<UpdateResult> {
  const result = await callApi<UpdateResult>(
    changeSetApiPaths(projectPrefix).revert(id, cardKey),
    'POST',
    { planId, ...(decisions && { decisions }) },
  );
  if (result.status === 'updated') {
    void revalidateWorkspace(prefixOf(projectPrefix), id);
  }
  return result;
}

/** Merges the changeset into the project as the user. */
export async function mergeChangeSet(
  id: string,
  projectPrefix?: string,
): Promise<MergeResult> {
  const prefix = prefixOf(projectPrefix);
  const result = await callApi<MergeResult>(
    changeSetApiPaths(prefix).merge(id),
    'POST',
  );
  void revalidateProject(prefix);
  return result;
}

/** Discards the changeset: it is closed without a merge. */
export async function discardChangeSet(id: string, projectPrefix?: string) {
  const paths = changeSetApiPaths(projectPrefix);
  await callApi(paths.one(id), 'DELETE');
  void mutate(paths.active());
}

/**
 * Reads again everything of a changeset that is cached: its summary and
 * the project routes served in it.
 */
export function revalidateWorkspace(projectPrefix: string, id: string) {
  return mutate((key) => {
    if (isChangeSetListKey(key, projectPrefix)) return true;
    const of = changeSetOfKey(key);
    return of?.projectPrefix === projectPrefix && of.id === id;
  });
}

/** Reads again the project's own cached data, none of its changesets'. */
function revalidateProject(projectPrefix: string) {
  return mutate((key) => {
    if (typeof key !== 'string' || !key.startsWith('/api/')) return false;
    const split = splitScopePath(key.slice('/api'.length));
    return (
      split?.scope.projectPrefix === projectPrefix &&
      // The changesets and the active one are the project's changesets.
      split.scope.changeSetId === undefined &&
      !isChangeSetListKey(key, projectPrefix)
    );
  });
}

// Actions after which what a changeset holds is different.
const CONTENT_ACTIONS = new Set<ChangeSetLifecycleAction>([
  'updated',
  'reverted',
]);

/**
 * Brings the cache up to date with a lifecycle event of a changeset of the
 * project: a running update's progress goes into the cached changeset as
 * it is; anything else reads the changeset again, and what it holds when
 * that changed. A merge changes the project too.
 */
export function refreshOnChangeSetEvent(
  projectPrefix: string,
  event: ChangeSetEvent,
) {
  const paths = changeSetApiPaths(projectPrefix);
  if (event.action === 'updating' && event.progress) {
    const progress = event.progress;
    void mutate<ChangeSetInfo>(
      paths.one(event.id),
      (info) => info && { ...info, updating: true, progress },
      { revalidate: false },
    );
    return;
  }
  if (CONTENT_ACTIONS.has(event.action)) {
    void revalidateWorkspace(projectPrefix, event.id);
  } else {
    void revalidateChangeSetSummary(projectPrefix, event.id);
  }
  if (event.action === 'merged') void revalidateProject(projectPrefix);
  if (
    event.action === 'activated' ||
    event.action === 'deactivated' ||
    event.action === 'merged' ||
    event.action === 'discarded'
  ) {
    void mutate(paths.active());
  }
}

/**
 * Brings the cache up to date after the project may have moved on: its
 * changesets may be behind it now, and what a merge would meet changes.
 */
export function refreshOnProjectUpdated(projectPrefix: string) {
  return mutate((key) => {
    if (isChangeSetListKey(key, projectPrefix)) return true;
    const of = changeSetOfKey(key);
    // The change list and the card diffs say which cards changed state in
    // the project, as it is now.
    return (
      of?.projectPrefix === projectPrefix &&
      (of.rest === '' ||
        of.rest === 'merge-check' ||
        of.rest === 'changes' ||
        of.rest.startsWith('changes/'))
    );
  });
}

/**
 * The URL of the page the user is on, in the scope `target`. The page of a
 * card that the target does not have becomes the cards page.
 */
export async function pathForScope(
  pathname: string,
  target: Scope,
): Promise<string> {
  const path = pathInScope(pathname, target);
  const cardKey = cardKeyOfPage(pageOfPath(pathname));
  if (!cardKey) return path;
  try {
    const tree = await callApi<QueryResult<'tree'>[]>(
      projectApiPaths(target.projectPrefix, target.changeSetId ?? null).tree(),
      'GET',
    );
    return findCard(tree, cardKey) ? path : `${scopeBasePath(target)}/cards`;
  } catch {
    return `${scopeBasePath(target)}/cards`;
  }
}

/**
 * Where the app goes in the project when it leaves a changeset that is
 * merged or discarded: the card that the page showed, if the project has
 * it, else the project's cards.
 */
export function projectPathFor(
  projectPrefix: string,
  cardKey?: string,
): Promise<string> {
  const project = { projectPrefix };
  const page = cardKey ? `/cards/${encodeURIComponent(cardKey)}` : '/cards';
  return pathForScope(`${scopeBasePath(project)}${page}`, project);
}
