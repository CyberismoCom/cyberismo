// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  ProjectNotFoundError,
  type CommitIdentity,
  type Permits,
  type ProjectDirectory,
  type Workspace,
} from '@cyberismo/data-handler';
import type { ActorRef, ProjectSummary } from '@cyberismo/model';

/** The authenticated user an MCP host puts in `AuthInfo.extra.user`. */
export interface McpUser {
  id: string;
  name: string;
  email: string;
  kind: 'user' | 'connector';
  /**
   * What the user may do in the project `prefix`, by the host's policy; the
   * user's handles are opened with it, and data-handler checks it.
   */
  permits: (prefix: string) => Permits;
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
 * The projects of the directory listed to the caller: those the host lets
 * them read.
 * @throws if the request carries no authenticated user.
 */
export async function listedProjects(
  directory: ProjectDirectory,
  auth: RequestAuth,
): Promise<ProjectSummary[]> {
  return directory.list(callerOf(auth).permits);
}

/**
 * The caller's handle over the project `prefix`, with the permits the host
 * gives the caller there.
 * @throws ProjectNotFoundError if the directory has no such project.
 */
export async function openFor(
  directory: ProjectDirectory,
  prefix: string,
  auth: RequestAuth,
  server: McpServer,
): Promise<Workspace> {
  const [actor, identity] = actorOf(auth, server);
  return directory.open(
    prefix,
    actor,
    callerOf(auth).permits(prefix),
    identity,
  );
}

/**
 * Resolve the caller's handle over the project named by projectPrefix.
 * @throws if the request carries no authenticated user, or the prefix is
 *   unknown or no projects are available.
 */
export async function resolveWorkspace(
  directory: ProjectDirectory,
  projectPrefix: string,
  auth: RequestAuth,
  server: McpServer,
): Promise<Workspace> {
  try {
    return await openFor(directory, projectPrefix, auth, server);
  } catch (error) {
    if (!(error instanceof ProjectNotFoundError)) {
      throw error;
    }
    const available = (await listedProjects(directory, auth)).map(
      (p) => p.prefix,
    );
    throw new Error(
      available.length === 0
        ? 'No workspaces available.'
        : `Unknown workspace '${projectPrefix}'. Available workspaces: ${available.join(', ')}. Ask the user which workspace to use before retrying.`,
      { cause: error },
    );
  }
}
