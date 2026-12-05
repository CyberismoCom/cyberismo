// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useMemo } from 'react';
import { useMatch, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ActorRef, ChangeList } from '@cyberismo/model';
import { scopeBasePath, scopedPath, scopeFromPath } from '../changesetScope';
import { formatDay, formatTime } from '../changeReview';
import { useChangeSet } from '../api/changesets';
import { useIsInCards } from './utils';

/** The scope of the current route: the project, or one of its changesets. */
export function useScope(): {
  projectPrefix?: string;
  changeSetId?: string;
  /** The app URL that the pages of the scope are under. */
  basePath: string;
} {
  const { projectPrefix, changeSetId } = useParams();
  return {
    projectPrefix,
    changeSetId,
    basePath: projectPrefix
      ? scopeBasePath({ projectPrefix, changeSetId })
      : '',
  };
}

/**
 * Makes the URL of a page of the current scope from the page as the app's
 * links name it, such as `/cards/KEY`. Links with it name the changeset
 * they are in, so that one opened in a new tab or copied stays in it.
 */
export function useScopedPath(): (page: string) => string {
  const { basePath } = useScope();
  return useCallback((page: string) => scopedPath(basePath, page), [basePath]);
}

/**
 * Whether the create button of the app bar makes a card: on the pages of
 * cards, and on the review page of an open changeset, which has no
 * resource to make.
 */
export function useCreatesCards(): boolean {
  const inCards = useIsInCards();
  const review = useMatch({
    path: '/projects/:projectPrefix/changesets/:changeSetId/review',
    end: false,
  });
  const { data: changeSet } = useChangeSet(review?.params.changeSetId);
  return inCards || (!!review && changeSet?.status === 'active');
}

/**
 * Dates and times of changesets in the app's language: a day, such as
 * "3 Dec"; its day and time apart, for strings that say "on {{date}} at
 * {{time}}"; and both together, such as "3 Dec, 14:02".
 */
export function useDateFormat() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  return useMemo(() => {
    const day = (iso: string) => formatDay(iso, language);
    const parts = (iso: string) => ({
      date: day(iso),
      time: formatTime(iso, language),
    });
    return {
      day,
      parts,
      dayTime: (iso: string) => t('changeset.reviewPage.dateTime', parts(iso)),
    };
  }, [t, language]);
}

/**
 * Whether the user writes into a changeset now. Outside the routes, such as
 * in a prompt that the app shows over every page, the URL tells.
 */
export function useInChangeSet(): boolean {
  const { changeSetId } = useParams();
  return (
    changeSetId !== undefined ||
    scopeFromPath(window.location.pathname)?.changeSetId !== undefined
  );
}

/** The labels of buttons that write, which say so in a changeset. */
export type WriteLabel =
  | 'add'
  | 'addState'
  | 'create'
  | 'createLinks'
  | 'createResource'
  | 'delete'
  | 'move'
  | 'remove'
  | 'save'
  | 'update';

// The label of each in a changeset.
const CHANGESET_LABELS: Record<WriteLabel, string> = {
  add: 'changeset.write.add',
  addState: 'changeset.write.addState',
  create: 'changeset.write.create',
  createLinks: 'changeset.write.create',
  createResource: 'changeset.write.createResource',
  delete: 'changeset.write.delete',
  move: 'changeset.write.move',
  remove: 'changeset.write.remove',
  save: 'changeset.write.save',
  update: 'changeset.write.update',
};

// The label of each in the project.
const PROJECT_LABELS: Record<WriteLabel, string> = {
  add: 'add',
  addState: 'workflowStates.addState',
  create: 'create',
  createLinks: 'createLinks.create',
  createResource: 'newResourceModal.create',
  delete: 'delete',
  move: 'move',
  remove: 'cleanConfirm',
  save: 'save',
  update: 'update',
};

/**
 * The label of a button that writes. In a changeset it names where the
 * edit goes, such as "Save to changeset"; in the project it is the usual
 * one.
 */
export function useWriteLabel() {
  const { t } = useTranslation();
  const inChangeSet = useInChangeSet();
  return useCallback(
    (label: WriteLabel, options: Record<string, unknown> = {}): string =>
      inChangeSet
        ? t(CHANGESET_LABELS[label], options)
        : t(PROJECT_LABELS[label], options),
    [inChangeSet, t],
  );
}

/**
 * Names an actor for the user: a person by name, an agent as the agent of
 * the person it acts for.
 */
export function useActorName() {
  const { t } = useTranslation();
  return useCallback(
    (actor: ActorRef): string =>
      actor.agent
        ? t('changeset.agentFor', {
            agent: actor.agent.name,
            person: actor.name,
          })
        : actor.name,
    [t],
  );
}

/**
 * What a changeset changes, such as "3 cards and 1 configuration change",
 * for a sentence to put it in. Empty when it changes nothing.
 */
export function useChangesSummary() {
  const { t } = useTranslation();
  return useCallback(
    (changes: ChangeList): string => {
      const { cards, configuration } = changes.counts;
      const cardsText = t('changeset.menu.cards', { count: cards });
      const configurationText = t('changeset.menu.configurationChanges', {
        count: configuration,
      });
      if (cards > 0 && configuration > 0) {
        return t('changeset.menu.summaryBoth', {
          cards: cardsText,
          configuration: configurationText,
        });
      }
      if (cards > 0) return cardsText;
      return configuration > 0 ? configurationText : '';
    },
    [t],
  );
}
