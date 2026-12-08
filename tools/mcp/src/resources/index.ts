// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ResourceTypeConfig } from '../lib/mcp-helpers.js';
import type { ProjectDirectory, Workspace } from '@cyberismo/data-handler';
import type { RequestAuth } from '../lib/resolve-project.js';
import { listedProjects, resolveWorkspace } from '../lib/resolve-project.js';

// Resource types that all follow the same showResources + showResource pattern
const resourceTypeConfigs: ResourceTypeConfig[] = [
  {
    name: 'calculations',
    uri: 'cyberismo:///calculations',
    description: 'All calculation definitions',
    resourceType: 'calculations' as const,
  },
  {
    name: 'field-types',
    uri: 'cyberismo:///field-types',
    description: 'All field type definitions',
    resourceType: 'fieldTypes' as const,
  },
  {
    name: 'graph-models',
    uri: 'cyberismo:///graph-models',
    description: 'All graph model definitions',
    resourceType: 'graphModels' as const,
  },
  {
    name: 'graph-views',
    uri: 'cyberismo:///graph-views',
    description: 'All graph view definitions',
    resourceType: 'graphViews' as const,
  },
  {
    name: 'link-types',
    uri: 'cyberismo:///link-types',
    description: 'All link type definitions',
    resourceType: 'linkTypes' as const,
  },
  {
    name: 'reports',
    uri: 'cyberismo:///reports',
    description: 'All report definitions',
    resourceType: 'reports' as const,
  },
] as const;

const json = (uri: string, value: unknown) => ({
  contents: [
    {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(value, null, 2),
    },
  ],
});

/**
 * Registers a resource of one workspace at
 * `cyberismo:///workspaces/{workspacePrefix}/<path>`, and at the earlier
 * `cyberismo:///projects/{projectPrefix}/<legacyPath>`, which keeps working.
 */
function registerWorkspaceResource(
  server: McpServer,
  directory: ProjectDirectory,
  resource: {
    name: string;
    path: string;
    legacyPath?: string;
    description: string;
    read: (ws: Workspace) => Promise<unknown>;
  },
) {
  const read = async (uri: URL, prefix: unknown, extra: RequestAuth) => {
    const ws = await resolveWorkspace(
      directory,
      prefix as string,
      extra,
      server,
    );
    return json(uri.href, await resource.read(ws));
  };
  server.registerResource(
    resource.name,
    new ResourceTemplate(
      `cyberismo:///workspaces/{workspacePrefix}/${resource.path}`,
      { list: undefined },
    ),
    { description: resource.description, mimeType: 'application/json' },
    (uri, { workspacePrefix }, extra) => read(uri, workspacePrefix, extra),
  );
  server.registerResource(
    `${resource.name}-legacy`,
    new ResourceTemplate(
      `cyberismo:///projects/{projectPrefix}/${resource.legacyPath ?? resource.path}`,
      { list: undefined },
    ),
    {
      description: `${resource.description}. Deprecated: use cyberismo:///workspaces/{workspacePrefix}/${resource.path}`,
      mimeType: 'application/json',
    },
    (uri, { projectPrefix }, extra) => read(uri, projectPrefix, extra),
  );
}

/**
 * Register all MCP resources
 */
export function registerResources(
  server: McpServer,
  directory: ProjectDirectory,
): void {
  // Workspace listing (static URI), and its earlier URI
  for (const [name, uri, description] of [
    ['workspaces', 'cyberismo:///workspaces', 'List all available workspaces'],
    [
      'projects',
      'cyberismo:///projects',
      'List all available workspaces. Deprecated: use cyberismo:///workspaces',
    ],
  ]) {
    server.registerResource(
      name,
      uri,
      { description, mimeType: 'application/json' },
      async (_uri, extra) => json(uri, await listedProjects(directory, extra)),
    );
  }

  registerWorkspaceResource(server, directory, {
    name: 'workspace',
    path: 'workspace',
    legacyPath: 'project',
    description: 'Workspace information and settings',
    read: (ws) => ws.settings.info(),
  });
  registerWorkspaceResource(server, directory, {
    name: 'cards',
    path: 'cards',
    description: 'Card tree with hierarchy',
    read: (ws) => ws.cards.tree(),
  });
  registerWorkspaceResource(server, directory, {
    name: 'card-types',
    path: 'card-types',
    description: 'All card type definitions',
    read: (ws) => ws.resources.contents('cardTypes'),
  });
  registerWorkspaceResource(server, directory, {
    name: 'workflows',
    path: 'workflows',
    description: 'All workflow definitions',
    read: (ws) => ws.resources.contents('workflows'),
  });
  registerWorkspaceResource(server, directory, {
    name: 'templates',
    path: 'templates',
    description: 'All template definitions',
    read: (ws) => ws.resources.contents('templates'),
  });

  for (const config of resourceTypeConfigs) {
    registerWorkspaceResource(server, directory, {
      name: config.name,
      path: config.name,
      description: config.description,
      read: async (ws) => {
        const names = await ws.resources.list(config.resourceType);
        return Promise.all(
          names.map((name) => ws.resources.show(name, config.resourceType)),
        );
      },
    });
  }
}
