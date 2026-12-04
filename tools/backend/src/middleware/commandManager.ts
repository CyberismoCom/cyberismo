// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context, MiddlewareHandler } from 'hono';
import type { ActorRef, CommitIdentity } from '@cyberismo/model';
import {
  ChangeSetNotFoundError,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import { getCurrentUser } from './auth.js';
import { UserRole, type UserInfo } from '../types.js';
import type { ProjectEvents } from '../domain/events/project-events.js';
import type { EventsByProject } from '../domain/events/events-by-project.js';

// Extend Hono Context type to include our custom properties
declare module 'hono' {
  interface ContextVariableMap {
    ws: Workspace;
    events: ProjectEvents;
    projectPath: string;
    directory: ProjectDirectory;
    eventsByProject: EventsByProject;
  }
}

/** The actor a user acts as. */
export function actorOf(user: UserInfo): ActorRef {
  return {
    kind: user.role === UserRole.Connector ? 'connector' : 'user',
    id: user.id,
    name: user.name,
  };
}

/** The git author of a user's commits. */
export function identityOf(user: UserInfo): CommitIdentity {
  return { name: user.name, email: user.email };
}

/** Where a project handle is opened. */
export interface AttachOptions {
  /**
   * Used instead of the `:projectPrefix` route param. This is needed in
   * export/SSG mode where routes are mounted at concrete paths (e.g.
   * `/api/projects/decision/...`) with no dynamic param.
   */
  fixedPrefix?: string;
  /**
   * Opens the changeset that the `:changeSetId` route param names instead
   * of the project: the project's routes then read and write the
   * changeset, and its events are the changeset's. Only a changeset's id
   * names one; 'main' and 'active' do not.
   */
  changeSet?: boolean;
}

/**
 * Middleware that opens the authenticated user's handle over the project,
 * or over one of its changesets, and puts it, with its events and the
 * directory, on the context. An unknown project is refused with
 * ProjectNotFoundError (404); a changeset that cannot be opened with
 * ChangeSetNotFoundError (404), ChangeSetClosedError (410) or
 * ChangeSetsUnavailableError (409).
 *
 * @param directory - Directory the project is opened from.
 * @param events - Events of the directory's projects.
 * @param options - Where the handle is opened.
 */
export const attachProjectDirectory = (
  directory: ProjectDirectory,
  events: EventsByProject,
  options: AttachOptions = {},
): MiddlewareHandler => {
  return async (c: Context, next) => {
    const prefix = c.req.param('projectPrefix') ?? options.fixedPrefix;
    if (!prefix) {
      return c.json({ error: 'Project prefix is required' }, 400);
    }
    const id = options.changeSet ? c.req.param('changeSetId')! : undefined;
    if (id === 'main' || id === 'active') {
      throw new ChangeSetNotFoundError(id);
    }
    const user = getCurrentUser(c);
    if (!user) {
      throw new Error('A project handle expects a user');
    }
    const actor = actorOf(user);
    const ws =
      id === undefined
        ? await directory.open(prefix, actor, identityOf(user))
        : await directory.open(prefix, actor, identityOf(user), {
            target: id,
          });
    c.set('directory', directory);
    c.set('eventsByProject', events);
    c.set(
      'events',
      id === undefined
        ? await events.for(prefix)
        : await events.forChangeSet(prefix, id),
    );
    c.set('ws', ws);
    c.set('projectPath', ws.path);
    await next();
  };
};
