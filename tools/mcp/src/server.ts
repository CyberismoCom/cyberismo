// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ProjectDirectory } from '@cyberismo/data-handler';
import { registerResources } from './resources/index.js';
import { registerTools } from './tools/index.js';
import { registerChangeSetTools } from './tools/changesets.js';
import { registerPrompts } from './prompts/index.js';
import { StrictMcpServer } from './lib/strict-server.js';
import packageJson from '../package.json' with { type: 'json' };

export interface McpServerOptions {
  name?: string;
  version?: string;
}

/**
 * Create an MCP server with all Cyberismo resources and tools registered.
 * The caller is responsible for connecting a transport (stdio, HTTP, etc.)
 *
 * The AI must call list_projects to discover available projects and pass
 * projectPrefix to every tool call.
 */
export function createMcpServer(
  directory: ProjectDirectory,
  options?: McpServerOptions,
): McpServer {
  const instructions = [
    'Call list_projects to discover available projects. Pass projectPrefix to every tool call.',
    ...(directory.changeSets
      ? [
          'When the user has an active changeset in a project, list_projects names it, and your reads and writes in that project go to it. Start one with start_changeset only when the user asks.',
        ]
      : []),
  ].join(' ');

  const server = new StrictMcpServer(
    {
      name: options?.name ?? 'cyberismo',
      version: options?.version ?? packageJson.version,
    },
    { instructions },
  );

  registerResources(server, directory);
  registerTools(server, directory);
  registerChangeSetTools(server, directory);
  registerPrompts(server, directory);

  return server;
}
