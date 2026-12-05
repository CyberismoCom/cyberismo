// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { ActorRef } from '@cyberismo/model';
import { scopeBasePath, scopeFromPath } from '../changesetScope';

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
