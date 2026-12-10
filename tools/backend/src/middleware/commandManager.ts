// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context, MiddlewareHandler } from 'hono';
import type { ActorRef } from '@cyberismo/model';
import type {
  Permits,
  ProjectDirectory,
  Workspace,
} from '@cyberismo/data-handler';
import { getCurrentUser } from './auth.js';
import type { UserInfo } from '../types.js';
import type { ProjectEvents } from '../routes/events/project-events.js';
import type { EventsByProject } from '../routes/events/events-by-project.js';
import type { AccessPolicy } from '../auth/policy.js';
import { isConnectorRoute } from '../auth/connector.js';
import { withLogContext } from '@cyberismo/node-common/log';

// Extend Hono Context type to include our custom properties
declare module 'hono' {
  interface ContextVariableMap {
    ws: Workspace;
    /** What the policy lets the user do in the project `ws` is over. */
    permits: Permits;
    events: ProjectEvents;
    projectPath: string;
    directory: ProjectDirectory;
    eventsByProject: EventsByProject;
  }
}

/** The actor a user acts as. */
export function actorOf(user: UserInfo): ActorRef {
  return {
    kind: user.kind ?? 'user',
    id: user.id,
    name: user.name,
  };
}

/**
 * Middleware that opens the authenticated user's handle with the permits the
 * policy gives them in the project (a connector's, on its routes, from
 * auth/connector.ts), and puts the handle, those permits, the
 * project's events and the directory on the context. An unknown project is
 * refused with ProjectNotFoundError (404); what the user may do there is
 * checked by data-handler as they do it. What the route logs carries the
 * project's prefix as `project`.
 *
 * @param directory - Directory the project is opened from.
 * @param events - Events of the directory's projects.
 * @param policy - What users may do.
 * @param fixedPrefix - When provided, used instead of the `:projectPrefix`
 *   route param. This is needed in export/SSG mode where routes are mounted
 *   at concrete paths (e.g. `/api/projects/decision/...`) with no dynamic
 *   param.
 */
export const attachProjectDirectory = (
  directory: ProjectDirectory,
  events: EventsByProject,
  policy: AccessPolicy,
  fixedPrefix?: string,
): MiddlewareHandler => {
  return async (c: Context, next) => {
    const prefix = c.req.param('projectPrefix') ?? fixedPrefix;
    if (!prefix) {
      return c.json({ error: 'Project prefix is required' }, 400);
    }
    c.set('project', prefix);
    // Opening the project included.
    await withLogContext({ project: prefix }, async () => {
      const user = getCurrentUser(c);
      if (!user) {
        throw new Error('A project handle expects a user');
      }
      const identity = { name: user.name, email: user.email };
      const permits =
        policy.connectorRoutes &&
        user.kind === 'connector' &&
        isConnectorRoute(c)
          ? policy.connectorRoutes(user, prefix)
          : policy.project(user, prefix);
      const ws = await directory.open(prefix, actorOf(user), permits, identity);
      c.set('directory', directory);
      c.set('eventsByProject', events);
      c.set('events', await events.for(prefix));
      c.set('ws', ws);
      c.set('permits', permits);
      c.set('projectPath', ws.path);
      await next();
    });
  };
};
