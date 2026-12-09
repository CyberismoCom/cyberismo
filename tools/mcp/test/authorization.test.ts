// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  PERMIT_READ,
  type Permits,
  type Workspace,
} from '@cyberismo/data-handler';
import { createMcpServer } from '../src/server.js';
import type { McpUser } from '../src/lib/resolve-project.js';
import { authenticated, TEST_USER, testDataPath } from './test-utils.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';

let ws: Workspace;
let root: string;
const clients: Client[] = [];

const userWith = (permits: Permits): McpUser => ({
  ...TEST_USER,
  permits: () => permits,
});
// What the backend's default policy gives an editor in a project.
const EDITOR: Permits = (request) =>
  request.action === 'project.read' || request.action === 'cards.write';

// A client of a session for `user`.
async function connect(user: McpUser): Promise<Client> {
  const session = createMcpServer(directoryOf(ws));
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await session.connect(authenticated(serverTransport, user));
  const client = new Client({ name: 'authz-client', version: '1.0.0' });
  await client.connect(clientTransport);
  clients.push(client);
  return client;
}

beforeAll(async () => {
  process.argv = [];
  // A copy, since some calls below change the project.
  root = await mkdtemp(join(tmpdir(), 'mcp-authz-'));
  const projectPath = join(root, 'decision-records');
  await cp(testDataPath, projectPath, { recursive: true });
  ws = await openTestWorkspace(projectPath);
});

afterAll(async () => {
  for (const client of clients) {
    await client.close();
  }
  await rm(root, { recursive: true, force: true });
});

// Arguments each tool in a project is called with below; enough to reach
// its data-handler operation.
const CARD = 'decision_5';
const ARGS: Record<string, Record<string, unknown>> = {
  create_card: { template: 'decision/templates/simplepage' },
  edit_card_content: { cardKey: CARD, content: 'x' },
  edit_card_metadata: { cardKey: CARD, field: 'title', value: 'x' },
  transition_card: { cardKey: CARD, transition: 'Approve' },
  move_card: { cardKey: CARD, destinationKey: 'root' },
  create_link: {
    sourceKey: CARD,
    destinationKey: 'decision_6',
    linkType: 'decision/linkTypes/test',
  },
  remove_link: {
    sourceKey: CARD,
    destinationKey: 'decision_6',
    linkType: 'decision/linkTypes/test',
  },
  create_attachment: { cardKey: CARD, filename: 'a.txt', content: 'eA==' },
  remove_card: { cardKey: CARD },
  create_label: { cardKey: CARD, label: 'x' },
  remove_label: { cardKey: CARD, label: 'x' },
  get_card: { cardKey: CARD },
  list_cards: {},
  list_templates: {},
  list_skills: {},
  get_skill: { name: 'decision/skills/none' },
  remove_attachment: { cardKey: CARD, filename: 'a.txt' },
  list_labels: {},
  rank_card_first: { cardKey: CARD },
  rank_card_after: { cardKey: CARD, afterCardKey: 'decision_6' },
  rank_card_by_index: { cardKey: CARD, index: 0 },
  create_card_type: {
    name: 'x',
    workflowName: 'decision/workflows/decision',
  },
  create_field_type: { name: 'x', dataType: 'shortText' },
  create_workflow: { name: 'x' },
  create_link_type: { name: 'x' },
  create_template: { name: 'x' },
  add_template_cards: {
    templateName: 'decision/templates/decision',
    cardTypeName: 'decision/cardTypes/decision',
  },
  delete_resource: {
    resourceType: 'calculations',
    name: 'decision/calculations/test',
  },
  validate_resource: { name: 'decision/cardTypes/decision' },
  update_file_resource: {
    resource: 'decision/cardTypes/decision',
    query: {
      key: 'displayName',
      operation: { name: 'change', target: 'x', to: 'x' },
    },
  },
  update_folder_resource: {
    resource: 'decision/calculations/test',
    query: {
      key: 'displayName',
      operation: { name: 'change', target: 'x', to: 'x' },
    },
  },
  create_calculation: { name: 'x' },
  run_query: { queryName: 'tree' },
  run_logic_program: { query: 'a.' },
  create_report: { name: 'x' },
  create_graph_model: { name: 'x' },
  create_graph_view: { name: 'x' },
  run_report: { reportName: 'decision/reports/none', cardKey: CARD },
  run_graph: { model: 'decision/graphModels/none', view: 'none' },
};

// The tools in ARGS that only read the project.
const READS = [
  'get_card',
  'list_cards',
  'list_templates',
  'list_skills',
  'get_skill',
  'list_labels',
  'validate_resource',
  'run_query',
  'run_logic_program',
  'run_report',
  'run_graph',
];

// The tools in ARGS that change the configuration; the other writes change
// cards.
const CONFIGURATION_WRITES = [
  'create_card_type',
  'create_field_type',
  'create_workflow',
  'create_link_type',
  'create_template',
  'add_template_cards',
  'delete_resource',
  'update_file_resource',
  'update_folder_resource',
  'create_calculation',
  'create_report',
  'create_graph_model',
  'create_graph_view',
];

describe('data-handler refuses every tool what the permits do not allow', () => {
  test('every tool in a project is in the table', async () => {
    const tools = (await (await connect(TEST_USER)).listTools()).tools
      .map((tool) => tool.name)
      .filter((name) => name !== 'list_workspaces' && name !== 'list_projects');
    expect(Object.keys(ARGS).sort()).toEqual(tools.sort());
  });

  test.each(READS)(
    '%s is refused by data-handler to a caller who may only write cards',
    async (name) => {
      const client = await connect(
        userWith((request) => request.action === 'cards.write'),
      );
      const result = await client.callTool({
        name,
        arguments: { workspacePrefix: 'decision', ...ARGS[name] },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        'Not permitted: project.read',
      );
    },
  );

  test('a project the caller may do nothing in is unknown to it', async () => {
    const client = await connect(userWith(() => false));
    const result = await client.callTool({
      name: 'list_cards',
      arguments: { workspacePrefix: 'decision' },
    });
    expect(result.isError).toBe(true);
    // As for a prefix no project has; it lists only the projects it may read.
    expect(JSON.stringify(result.content)).toContain('No workspaces available');
    expect(JSON.stringify(result.content)).not.toContain('Not permitted');
  });

  test.each(
    Object.keys(ARGS)
      .filter((name) => !READS.includes(name))
      .map((name) => [
        name,
        CONFIGURATION_WRITES.includes(name)
          ? 'configuration.write'
          : 'cards.write',
      ]),
  )(
    '%s is refused by data-handler under read-only permits, needing %s',
    async (name, action) => {
      const client = await connect(userWith(PERMIT_READ));
      const result = await client.callTool({
        name,
        arguments: { workspacePrefix: 'decision', ...ARGS[name] },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        `Not permitted: ${action}`,
      );
    },
  );

  test.each(CONFIGURATION_WRITES)(
    '%s is refused by data-handler to an editor',
    async (name) => {
      const client = await connect(userWith(EDITOR));
      const result = await client.callTool({
        name,
        arguments: { workspacePrefix: 'decision', ...ARGS[name] },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        'Not permitted: configuration.write',
      );
    },
  );
});

describe('a template card is written as configuration', () => {
  const TEMPLATE_CARD = 'decision_1';
  const linkType = 'decision/linkTypes/test';
  // Every tool that writes a card by its key, on a template card.
  test.each([
    ['edit_card_content', { cardKey: TEMPLATE_CARD, content: 'x' }],
    [
      'edit_card_metadata',
      { cardKey: TEMPLATE_CARD, field: 'title', value: 'x' },
    ],
    ['move_card', { cardKey: TEMPLATE_CARD, destinationKey: 'root' }],
    [
      'create_link',
      { sourceKey: 'x:y', destinationKey: TEMPLATE_CARD, linkType },
    ],
    [
      'remove_link',
      { sourceKey: TEMPLATE_CARD, destinationKey: 'decision_6', linkType },
    ],
    [
      'create_attachment',
      { cardKey: TEMPLATE_CARD, filename: 'a.txt', content: 'eA==' },
    ],
    ['remove_attachment', { cardKey: TEMPLATE_CARD, filename: 'a.txt' }],
    ['remove_card', { cardKey: TEMPLATE_CARD }],
    ['create_label', { cardKey: TEMPLATE_CARD, label: 'x' }],
    ['remove_label', { cardKey: TEMPLATE_CARD, label: 'x' }],
    ['rank_card_first', { cardKey: TEMPLATE_CARD }],
    ['rank_card_after', { cardKey: TEMPLATE_CARD, afterCardKey: 'decision_3' }],
    ['rank_card_by_index', { cardKey: TEMPLATE_CARD, index: 0 }],
  ])('%s is refused to an editor', async (name, args) => {
    const client = await connect(userWith(EDITOR));
    const result = await client.callTool({
      name,
      arguments: { workspacePrefix: 'decision', ...args },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      'Not permitted: configuration.write',
    );
  });
});

describe('a project is listed to those who may read it', () => {
  const listings = async (permits: Permits) => {
    const client = await connect(userWith(permits));
    const listed = await client.callTool({
      name: 'list_workspaces',
      arguments: {},
    });
    const resource = await client.readResource({
      uri: 'cyberismo:///workspaces',
    });
    const hint = await client.callTool({
      name: 'get_card',
      arguments: { workspacePrefix: 'nowhere', cardKey: CARD },
    });
    const { prompts } = await client.listPrompts();
    return {
      tool: JSON.parse((listed.content as { text: string }[])[0].text)
        .workspaces as { prefix: string }[],
      resource: JSON.parse((resource.contents[0] as { text: string }).text),
      hint: JSON.stringify(hint.content),
      prompts,
    };
  };

  test('a user who may read finds the project', async () => {
    const { tool, resource } = await listings(PERMIT_READ);
    expect(tool.map((p) => p.prefix)).toEqual(['decision']);
    expect(resource.map((p: { prefix: string }) => p.prefix)).toEqual([
      'decision',
    ]);
  });

  test('a user granted nothing sees no project', async () => {
    const { tool, resource, prompts } = await listings(() => false);
    expect(tool).toEqual([]);
    expect(resource).toEqual([]);
    expect(prompts).toEqual([]);
  });

  test('the unknown-project hint names only listed projects', async () => {
    expect((await listings(PERMIT_READ)).hint).toContain(
      'Available workspaces: decision',
    );
    expect((await listings(() => false)).hint).toContain(
      'No workspaces available.',
    );
  });
});
