// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  ChangeSetsUnavailableError,
  ProjectNotFoundError,
  type ChangeSets,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import type { ActorRef, ChangeSetInfo, CommitIdentity } from '@cyberismo/model';

/** The authenticated user an MCP host puts in `AuthInfo.extra.user`. */
export interface McpUser {
  id: string;
  name: string;
  email: string;
  kind: 'user' | 'connector';
}

/** The part of a request's context that names who is calling. */
export interface RequestAuth {
  authInfo?: AuthInfo;
}

/**
 * The authenticated user of a request.
 * @throws if the request carries no authenticated user.
 */
export function callerOf({ authInfo }: RequestAuth): McpUser {
  const user = authInfo?.extra?.user as McpUser | undefined;
  if (!user) {
    throw new Error('MCP request has no authenticated user');
  }
  return user;
}

/**
 * The authenticated user of a request as an actor, with their git identity;
 * the MCP client acts as the user's agent.
 * @throws if the request carries no authenticated user.
 */
export function actorOf(
  auth: RequestAuth,
  server: McpServer,
): [ActorRef, CommitIdentity] {
  const user = callerOf(auth);
  const client = server.server.getClientVersion()?.name;
  return [
    {
      kind: user.kind,
      id: user.id,
      name: user.name,
      ...(client && { agent: { name: client } }),
    },
    { name: user.name, email: user.email },
  ];
}

/**
 * Resolve the caller's handle over the project named by projectPrefix. The
 * handle is over the user's active changeset in the project when they have
 * one: an agent works where its user works.
 * @throws if the request carries no authenticated user, or the prefix is
 *   unknown or no projects are available.
 */
export async function resolveWorkspace(
  directory: ProjectDirectory,
  projectPrefix: string,
  auth: RequestAuth,
  server: McpServer,
): Promise<Workspace> {
  const [actor, identity] = actorOf(auth, server);
  return withProjectNamed(directory, projectPrefix, () =>
    directory.open(projectPrefix, actor, identity, { target: 'active' }),
  );
}

/**
 * Resolve the caller's handle over the changesets of the project named by
 * projectPrefix.
 * @throws if the request carries no authenticated user, or the prefix is
 *   unknown or no projects are available.
 * @throws ChangeSetsUnavailableError if the project cannot have changesets.
 */
export async function resolveChangeSets(
  directory: ProjectDirectory,
  projectPrefix: string,
  auth: RequestAuth,
  server: McpServer,
): Promise<ChangeSets> {
  const [actor, identity] = actorOf(auth, server);
  const changeSets = await withProjectNamed(
    directory,
    projectPrefix,
    async () => directory.changeSets?.(projectPrefix, actor, identity),
  );
  if (!changeSets) {
    throw new ChangeSetsUnavailableError(projectPrefix);
  }
  return changeSets;
}

/**
 * The active changeset of the caller in the project with `prefix`.
 * @returns undefined when the caller works in the project itself, the
 *   project cannot have changesets, the project has gone since it was
 *   listed, or its changesets cannot be read. The last is logged, so that
 *   one project cannot hide the others.
 */
export async function activeChangeSetOf(
  directory: ProjectDirectory,
  prefix: string,
  [actor, identity]: [ActorRef, CommitIdentity],
): Promise<ChangeSetInfo | undefined> {
  try {
    return await (
      await directory.changeSets?.(prefix, actor, identity)
    )?.active();
  } catch (error) {
    if (!(error instanceof ProjectNotFoundError)) {
      console.error(
        `Could not read the active changeset in project '${prefix}':`,
        error,
      );
    }
    return undefined;
  }
}

// Runs `open`, saying which projects there are if it names none.
async function withProjectNamed<T>(
  directory: ProjectDirectory,
  projectPrefix: string,
  open: () => Promise<T>,
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    if (!(error instanceof ProjectNotFoundError)) {
      throw error;
    }
    const available = (await directory.list()).map((p) => p.prefix);
    throw new Error(
      available.length === 0
        ? 'No projects available.'
        : `Unknown project '${projectPrefix}'. Available projects: ${available.join(', ')}. Ask the user which project to use before retrying.`,
      { cause: error },
    );
  }
}
