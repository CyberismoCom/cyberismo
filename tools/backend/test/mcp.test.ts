// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { logToStream } from '@cyberismo/node-common/log';
import { roleApp, setPolicy } from './helpers/policy.js';
import { MockAuthProvider } from '../src/auth/mock.js';
import type { UserInfo } from '../src/types.js';
import { MockRole, type MockUserInfo } from '../src/auth/mock.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';
import { buildProject } from '../../data-handler/test/helpers/project-builder.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

const fileUrl = fileURLToPath(import.meta.url);
const dirname = path.dirname(fileUrl);

let app: ReturnType<typeof roleApp>;

beforeAll(async () => {
  // Fixes weird issue with asciidoctor
  process.argv = [];
  const ws = await openTestWorkspace(
    path.resolve(
      dirname,
      '../../data-handler/test/test-data/valid/decision-records',
    ),
  );
  app = roleApp(new MockAuthProvider(), directoryOf(ws));
});

describe('MCP HTTP Endpoint', () => {
  test('POST /mcp with initialize message returns a response', async () => {
    const initMessage = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'test-client',
          version: '1.0.0',
        },
      },
    };

    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(initMessage),
    });

    expect(response).not.toBe(null);
    // MCP returns either JSON or SSE stream
    expect([200, 202]).toContain(response.status);
  });

  test('a tool call on a session is committed as the request user', async () => {
    const project = await buildProject({
      git: true,
      cards: [{ title: 'Alpha' }],
    });
    const ws = await openTestWorkspace(project.path, { autocommit: true });
    try {
      // The same user, renamed after initializing the session: commits must
      // follow each request's user, not the one the session started with.
      let user: MockUserInfo = {
        id: 'dana-1',
        email: 'dana@example.com',
        name: 'Dana Editor',
        role: MockRole.Editor,
      };
      const sessionApp = roleApp(
        { authenticate: async () => user },
        directoryOf(ws),
      );
      const post = (body: object, sessionId?: string) =>
        sessionApp.request('/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(sessionId && { 'mcp-session-id': sessionId }),
          },
          body: JSON.stringify(body),
        });
      // The JSON-RPC message in an SSE response.
      const message = async (response: Response) =>
        JSON.parse(
          (await response.text())
            .split('\n')
            .find((line) => line.startsWith('data: '))!
            .slice('data: '.length),
        );

      const init = await post({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });
      const sessionId = init.headers.get('mcp-session-id')!;
      await post(
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        sessionId,
      );

      user = { ...user, name: 'Dana Renamed', email: 'dana@new.example.com' };
      const records: Record<string, unknown>[] = [];
      logToStream({
        stream: { write: (line) => records.push(JSON.parse(line)) },
        level: 'trace',
      });
      const response = await post(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'edit_card_metadata',
            arguments: {
              projectPrefix: 'test',
              cardKey: project.keys[0],
              field: 'title',
              value: 'Renamed',
            },
          },
        },
        sessionId,
      );
      const call = await message(response);
      expect(call.result.isError).toBeFalsy();
      // What the tool call logged carries the ID of the request it came in.
      const commits = records.filter(
        (record) => record.module === 'GitManager',
      );
      expect(commits).not.toEqual([]);
      for (const record of commits) {
        expect(record.requestId).toBe(response.headers.get('X-Request-Id'));
      }

      const { stdout } = await promisify(execFile)(
        'git',
        ['log', '-1', '--format=%an <%ae>'],
        { cwd: project.path },
      );
      expect(stdout.trim()).toBe('Dana Renamed <dana@new.example.com>');
    } finally {
      await project.cleanup();
    }
  });

  describe('a session belongs to the user who opened it', () => {
    const owner: MockUserInfo = {
      id: 'owner-1',
      email: 'owner@example.com',
      name: 'Owner',
      role: MockRole.Editor,
    };
    let user: UserInfo;
    let sessionApp: ReturnType<typeof roleApp>;

    beforeAll(async () => {
      const ws = await openTestWorkspace(
        path.resolve(
          dirname,
          '../../data-handler/test/test-data/valid/decision-records',
        ),
      );
      sessionApp = roleApp({ authenticate: async () => user }, directoryOf(ws));
    });

    const send = (method: string, sessionId: string, body?: object) =>
      sessionApp.request('/mcp', {
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId,
        },
        ...(body && { body: JSON.stringify(body) }),
      });

    const openSession = async () => {
      const init = await sessionApp.request('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          },
        }),
      });
      const sessionId = init.headers.get('mcp-session-id')!;
      await send('POST', sessionId, {
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      return sessionId;
    };

    test.each([
      { method: 'POST', body: { jsonrpc: '2.0', id: 2, method: 'ping' } },
      { method: 'GET', body: undefined },
      { method: 'DELETE', body: undefined },
    ])(
      '$method by another user is answered as an unknown session',
      async ({ method, body }) => {
        user = owner;
        const sessionId = await openSession();

        user = { ...owner, id: 'other-1', email: 'other@example.com' };
        const unknown = await send(method, 'nonexistent-session-id', body);
        const response = await send(method, sessionId, body);
        expect(response.status).toBe(unknown.status);
        expect(await response.json()).toEqual(await unknown.json());

        user = owner;
        const call = await send('POST', sessionId, {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'list_projects', arguments: {} },
        });
        expect(call.status).toBe(200);
        const message = JSON.parse(
          (await call.text())
            .split('\n')
            .find((line) => line.startsWith('data: '))!
            .slice('data: '.length),
        );
        expect(message.result.isError).toBeFalsy();
      },
    );
  });

  test('DELETE /mcp without session returns success', async () => {
    const response = await app.request('/mcp', {
      method: 'DELETE',
    });

    expect(response).not.toBe(null);
    expect(response.status).toBe(200);

    const result = await response.json();
    expect(result.message).toBe('Session closed');
  });

  test('POST /mcp with unknown session ID returns 404', async () => {
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'mcp-session-id': 'nonexistent-session-id',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });

    expect(response.status).toBe(404);
    const result = await response.json();
    expect(result.error).toBe('Unknown session ID');
  });

  test('POST /mcp with invalid JSON returns error', async () => {
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: 'invalid json',
    });

    expect(response).not.toBe(null);
    // Should return an error status
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  describe('what a user may do follows their permits', () => {
    let role: MockRole;
    let byRole: ReturnType<typeof roleApp>;
    let projectPath: string;

    beforeAll(async () => {
      projectPath = await createTempTestData('decision-records');
      const ws = await openTestWorkspace(projectPath);
      byRole = roleApp(
        {
          authenticate: async () => ({
            id: `${role}-user`,
            email: `${role}@example.com`,
            name: `${role} user`,
            role,
          }),
        },
        directoryOf(ws),
      );
    });

    afterAll(async () => {
      await cleanupTempTestData(projectPath);
    });

    const post = (body: object, sessionId?: string) =>
      byRole.request('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(sessionId && { 'mcp-session-id': sessionId }),
        },
        body: JSON.stringify(body),
      });
    const message = async (response: Response) =>
      JSON.parse(
        (await response.text())
          .split('\n')
          .find((line) => line.startsWith('data: '))!
          .slice('data: '.length),
      );
    const initialize = (asRole: MockRole) => {
      role = asRole;
      return post({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });
    };
    const sessionAs = async (asRole: MockRole) => {
      const init = await initialize(asRole);
      expect(init.status).toBe(200);
      const sessionId = init.headers.get('mcp-session-id')!;
      await post(
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        sessionId,
      );
      return sessionId;
    };
    const tools = async (sessionId: string): Promise<string[]> =>
      (
        await message(
          await post(
            { jsonrpc: '2.0', id: 2, method: 'tools/list' },
            sessionId,
          ),
        )
      ).result.tools.map((tool: { name: string }) => tool.name);
    const call = async (
      sessionId: string,
      name: string,
      args: Record<string, unknown>,
    ) =>
      (
        await message(
          await post(
            {
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: { name, arguments: args },
            },
            sessionId,
          ),
        )
      ).result;

    test.each([MockRole.Reader, MockRole.Connector])(
      'refuses a %s, who may not change cards',
      async (asRole) => {
        const response = await initialize(asRole);
        expect(response.status).toBe(403);
        expect((await response.json()).code).toBe('permission-denied');
      },
    );

    test('only an admin connects while the instance is frozen', async () => {
      setPolicy({ readOnly: true, projects: {} });
      try {
        expect((await initialize(MockRole.Editor)).status).toBe(403);
        expect((await initialize(MockRole.Admin)).status).toBe(200);
      } finally {
        setPolicy({ readOnly: false, projects: {} });
      }
    });

    test('an editor changes cards, and is refused a configuration change', async () => {
      const sessionId = await sessionAs(MockRole.Editor);
      // Every user is offered the same tools.
      expect(await tools(sessionId)).toEqual(
        expect.arrayContaining(['get_card', 'create_card', 'create_card_type']),
      );
      const label = await call(sessionId, 'create_label', {
        projectPrefix: 'decision',
        cardKey: 'decision_5',
        label: 'by-editor',
      });
      expect(label.isError).toBeFalsy();
      const cardType = await call(sessionId, 'create_card_type', {
        projectPrefix: 'decision',
        name: 'by-editor',
        workflowName: 'decision/workflows/decision',
      });
      expect(cardType.isError).toBe(true);
      expect(JSON.stringify(cardType.content)).toContain(
        'Not permitted: configuration.write',
      );
    });

    test("a project the policy leaves only reading is read, and refuses an editor's changes", async () => {
      setPolicy({
        readOnly: false,
        projects: { decision: { readOnly: true } },
      });
      try {
        const sessionId = await sessionAs(MockRole.Editor);
        const read = await call(sessionId, 'get_card', {
          projectPrefix: 'decision',
          cardKey: 'decision_5',
        });
        expect(read.isError).toBeFalsy();
        const label = await call(sessionId, 'create_label', {
          projectPrefix: 'decision',
          cardKey: 'decision_5',
          label: 'while-frozen',
        });
        expect(label.isError).toBe(true);
        expect(JSON.stringify(label.content)).toContain(
          'Not permitted: cards.write',
        );
      } finally {
        setPolicy({ readOnly: false, projects: {} });
      }
    });
  });
});
