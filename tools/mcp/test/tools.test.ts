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

type TextContent = { type: string; text: string };
const contentOf = (result: Record<string, unknown>) =>
  result.content as TextContent[];

describe('MCP Tools via Client', () => {
  test('refuses calls without an authenticated user, reads included', async () => {
    const server = createMcpServer(directoryOf(ws));
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const anonymous = new Client({ name: 'anonymous', version: '1.0.0' });
    await anonymous.connect(clientTransport);
    try {
      for (const [name, args] of [
        ['list_workspaces', {}],
        ['list_projects', {}],
        ['get_card', { workspacePrefix: 'decision', cardKey: 'decision_5' }],
      ] as const) {
        const result = await anonymous.callTool({ name, arguments: args });
        expect(result.isError).toBe(true);
        expect(contentOf(result)[0].text).toContain(
          'MCP request has no authenticated user',
        );
      }
    } finally {
      await anonymous.close();
    }
  });

  test('list_workspaces returns available workspaces', async () => {
    const result = await client.callTool({
      name: 'list_workspaces',
      arguments: {},
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(parsed.workspaces.map((p: { prefix: string }) => p.prefix)).toEqual([
      'decision',
    ]);
  });

  test('the earlier names list_projects and projectPrefix keep working', async () => {
    const listed = await client.callTool({
      name: 'list_projects',
      arguments: {},
    });
    expect(listed.isError).toBeFalsy();
    expect(
      JSON.parse(contentOf(listed)[0].text).projects.map(
        (p: { prefix: string }) => p.prefix,
      ),
    ).toEqual(['decision']);

    const text = async (args: Record<string, string>) =>
      contentOf(
        await client.callTool({
          name: 'get_card',
          arguments: { cardKey: 'decision_5', ...args },
        }),
      )[0].text;
    expect(await text({ projectPrefix: 'decision' })).toEqual(
      await text({ workspacePrefix: 'decision' }),
    );
  });

  test('get_card returns rendered card data', async () => {
    const result = await client.callTool({
      name: 'get_card',
      arguments: { workspacePrefix: 'decision', cardKey: 'decision_5' },
    });

    expect(result.isError).toBeFalsy();
    expect(contentOf(result)).toHaveLength(1);

    const content = contentOf(result)[0];
    expect(content).toHaveProperty('type', 'text');
    const parsed = JSON.parse(content.text);

    expect(parsed.success).toBe(true);
    expect(parsed.card.key).toBe('decision_5');
    expect(parsed.card.title).toBeDefined();
    expect(parsed.card.cardType).toBeDefined();
    expect(parsed.card.workflowState).toBeDefined();
    expect(parsed.card.rawContent).toBeDefined();
    expect(parsed.card.parsedContent).toBeDefined();
    expect(Array.isArray(parsed.card.fields)).toBe(true);
    expect(Array.isArray(parsed.card.availableTransitions)).toBe(true);
    expect(Array.isArray(parsed.card.labels)).toBe(true);
    expect(Array.isArray(parsed.card.links)).toBe(true);
    expect(parsed.card.deniedOperations).toBeDefined();
  });

  test('get_card with raw mode returns basic data', async () => {
    const result = await client.callTool({
      name: 'get_card',
      arguments: {
        workspacePrefix: 'decision',
        cardKey: 'decision_5',
        raw: true,
      },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(parsed.card.key).toBe('decision_5');
  });

  test('get_card returns error for invalid key', async () => {
    const result = await client.callTool({
      name: 'get_card',
      arguments: {
        workspacePrefix: 'decision',
        cardKey: 'nonexistent_key_999',
      },
    });

    expect(result.isError).toBe(true);
    const text = contentOf(result)[0].text;
    expect(text).toContain('Error getting card');
  });

  test('list_cards returns card tree', async () => {
    const result = await client.callTool({
      name: 'list_cards',
      arguments: { workspacePrefix: 'decision' },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(Array.isArray(parsed.cards)).toBe(true);
    expect(parsed.cards.length).toBeGreaterThan(0);
  });

  test('list_templates returns templates', async () => {
    const result = await client.callTool({
      name: 'list_templates',
      arguments: { workspacePrefix: 'decision' },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(Array.isArray(parsed.templates)).toBe(true);
  });

  test('list_labels returns labels array', async () => {
    const result = await client.callTool({
      name: 'list_labels',
      arguments: { workspacePrefix: 'decision' },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(Array.isArray(parsed.labels)).toBe(true);
  });

  test('run_query with tree returns results', async () => {
    const result = await client.callTool({
      name: 'run_query',
      arguments: { workspacePrefix: 'decision', queryName: 'tree' },
    });

    expect(result.isError).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(Array.isArray(parsed.results)).toBe(true);
    expect(parsed.results.length).toBeGreaterThan(0);
  });

  test('run_query passes the card it is given', async () => {
    const result = await client.callTool({
      name: 'run_query',
      arguments: {
        workspacePrefix: 'decision',
        queryName: 'card',
        options: { cardKey: 'decision_5' },
      },
    });

    expect(result.isError, contentOf(result)[0].text).toBeFalsy();
    const { results } = JSON.parse(contentOf(result)[0].text);
    expect(results.map((card: { key: string }) => card.key)).toEqual([
      'decision_5',
    ]);
  });

  test('run_logic_program returns the atoms the program shows', async () => {
    const result = await client.callTool({
      name: 'run_logic_program',
      arguments: {
        projectPrefix: 'decision',
        query:
          'me(C) :- card(C), C = decision_5.\nn(N) :- N = #count { C : card(C) }.\n#show me/1.\n#show n/1.',
      },
    });

    expect(result.isError, contentOf(result)[0].text).toBeFalsy();
    const parsed = JSON.parse(contentOf(result)[0].text);
    expect(parsed.success).toBe(true);
    expect(parsed.truncated).toBe(false);
    expect(parsed.shownCount).toBe(2);
    expect(parsed.shown.map((p: { predicate: string }) => p.predicate)).toEqual(
      ['me/1', 'n/1'],
    );
    expect(parsed.shown[0].atoms).toEqual(['me(decision_5)']);
  });

  test('run_logic_program reports a program that does not parse', async () => {
    const result = await client.callTool({
      name: 'run_logic_program',
      arguments: { projectPrefix: 'decision', query: 'p(X :- ' },
    });

    expect(result.isError).toBe(true);
    expect(contentOf(result)[0].text).toContain('Parsing failed');
  });

  test('run_query refuses options of the wrong type', async () => {
    const result = await client.callTool({
      name: 'run_query',
      arguments: {
        workspacePrefix: 'decision',
        queryName: 'tree',
        options: { cardKey: 'decision_5', recursive: 'yes' },
      },
    });

    expect(result.isError).toBe(true);
    expect(contentOf(result)[0].text).toMatch(/recursive/);
  });

  test('run_graph names a view that does not exist', async () => {
    const result = await client.callTool({
      name: 'run_graph',
      arguments: {
        workspacePrefix: 'decision',
        model: 'decision/graphModels/test',
        view: 'decision/graphViews/nope',
      },
    });

    expect(result.isError).toBe(true);
    expect(contentOf(result)[0].text).toContain('decision/graphViews/nope');
  });
});

describe('undeclared tool arguments', () => {
  // Paths of object schemas under `schema` that declare properties but allow
  // other keys.
  const openObjects = (schema: unknown, path: string): string[] => {
    if (typeof schema !== 'object' || schema === null) return [];
    const node = schema as Record<string, unknown>;
    const open =
      Object.keys(node.properties ?? {}).length > 0 &&
      node.additionalProperties !== false;
    return [
      ...(open ? [path] : []),
      ...Object.entries(node).flatMap(([key, value]) =>
        openObjects(value, `${path}.${key}`),
      ),
    ];
  };

  test('every listed input schema refuses them', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('create_card');
    const open = tools.flatMap((tool) =>
      openObjects(tool.inputSchema, tool.name),
    );
    expect(open).toEqual([]);
  });

  test('a misnamed argument fails the call', async () => {
    const result = await client.callTool({
      name: 'create_card',
      arguments: {
        workspacePrefix: 'decision',
        template: 'decision/templates/simplepage',
        parentCardKey: 'decision_5',
      },
    });
    expect(result.isError).toBe(true);
    expect(contentOf(result)[0].text).toContain(
      'Unrecognized key: "parentCardKey"',
    );
  });
});
