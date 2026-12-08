// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeAll, afterAll, describe, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type Workspace } from '@cyberismo/data-handler';
import { createMcpServer } from '../src/server.js';
import { authenticated, testDataPath } from './test-utils.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

let ws: Workspace;
let client: Client;

// Fixes weird issue with asciidoctor
beforeAll(async () => {
  process.argv = [];
  ws = await openTestWorkspace(testDataPath);

  const server = createMcpServer(directoryOf(ws));
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await server.connect(authenticated(serverTransport));

  client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
});

afterAll(async () => {
  await client.close();
});

describe('MCP Resources via Client', () => {
  test('listResources returns static projects resource', async () => {
    const result = await client.listResources();
    const names = result.resources.map((r) => r.name);

    expect(names).toContain('workspaces');
    expect(names).toContain('projects');
  });

  test('listResourceTemplates returns all project-scoped resources', async () => {
    const result = await client.listResourceTemplates();
    const names = result.resourceTemplates.map((r) => r.name);

    expect(names).toContain('workspace');
    expect(names).toContain('workspace-legacy');
    expect(names).toContain('cards');
    expect(names).toContain('card-types');
    expect(names).toContain('workflows');
    expect(names).toContain('templates');
    expect(names).toContain('link-types');
    expect(names).toContain('field-types');
    expect(names).toContain('calculations');
    expect(names).toContain('reports');
    expect(names).toContain('graph-models');
    expect(names).toContain('graph-views');
  });

  test('the earlier project URIs return the same contents', async () => {
    for (const [legacy, current] of [
      ['cyberismo:///projects', 'cyberismo:///workspaces'],
      [
        'cyberismo:///projects/decision/project',
        'cyberismo:///workspaces/decision/workspace',
      ],
      [
        'cyberismo:///projects/decision/cards',
        'cyberismo:///workspaces/decision/cards',
      ],
      [
        'cyberismo:///projects/decision/reports',
        'cyberismo:///workspaces/decision/reports',
      ],
    ]) {
      const text = async (uri: string) =>
        ((await client.readResource({ uri })).contents[0] as { text: string })
          .text;
      expect(await text(legacy)).toEqual(await text(current));
    }
  });

  test('resource templates use cyberismo:// URI scheme', async () => {
    const result = await client.listResourceTemplates();
    for (const template of result.resourceTemplates) {
      expect(template.uriTemplate).toMatch(/^cyberismo:\/\/\//);
    }
  });

  test('projects resource returns project list', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces',
    });

    expect(result.contents).toHaveLength(1);
    const parsed = JSON.parse((result.contents[0] as { text: string }).text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed[0].prefix).toBe('decision');
  });

  test('project resource returns valid JSON', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces/decision/workspace',
    });

    expect(result.contents).toHaveLength(1);
    const content = result.contents[0];
    expect(content.mimeType).toBe('application/json');

    const parsed = JSON.parse((content as { text: string }).text);
    expect(parsed.name).toBe('decision');
  });

  test('card-types resource returns array', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces/decision/card-types',
    });

    expect(result.contents).toHaveLength(1);
    const parsed = JSON.parse((result.contents[0] as { text: string }).text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThan(0);
  });

  test('workflows resource returns array', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces/decision/workflows',
    });

    expect(result.contents).toHaveLength(1);
    const parsed = JSON.parse((result.contents[0] as { text: string }).text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed.length).toBeGreaterThan(0);
  });

  test('templates resource returns array', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces/decision/templates',
    });

    expect(result.contents).toHaveLength(1);
    const parsed = JSON.parse((result.contents[0] as { text: string }).text);
    expect(Array.isArray(parsed)).toBe(true);
  });

  test('field-types resource returns array', async () => {
    const result = await client.readResource({
      uri: 'cyberismo:///workspaces/decision/field-types',
    });

    expect(result.contents).toHaveLength(1);
    const parsed = JSON.parse((result.contents[0] as { text: string }).text);
    expect(Array.isArray(parsed)).toBe(true);
  });
});
