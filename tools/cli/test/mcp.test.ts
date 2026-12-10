// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// `cyberismo mcp`: the built binary serves the MCP server over stdio, as an
// MCP client such as Claude Code starts it.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';

const bin = join(import.meta.dirname, '..', 'bin', 'run');
const run = promisify(execFile);

let project: BuiltProject;
let configDir: string;
let env: Record<string, string>;
let transport: StdioClientTransport;
let client: Client;
let stderr: string;

// The text of a tool result, parsed as JSON.
async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as { type: string; text: string }[];
  return { isError: result.isError, data: JSON.parse(content.text) };
}

describe('mcp', () => {
  beforeEach(async () => {
    project = await buildProject({
      git: true,
      templates: [{ name: 'page', cards: [{ title: 'Template page' }] }],
      reports: {
        debug: { query: '', content: '{{log "report-log-marker"}}Reported' },
      },
      cards: [
        { title: 'Alpha' },
        // Rendering them warns and logs: neither may reach stdout.
        { title: 'Xref', content: 'See xref:nonexistent_card.adoc[x].' },
        {
          title: 'Report',
          content: '{{#report}}"name": "test/reports/debug"{{/report}}',
        },
      ],
    });
    // The local user comes from git; pin it with a home folder of its own, so
    // that the developer's own git configuration does not matter.
    configDir = await mkdtemp(join(tmpdir(), 'cyberismo-mcp-home-'));
    await writeFile(
      join(configDir, '.gitconfig'),
      '[user]\n\tname = Stdio Tester\n\temail = stdio-tester@example.com\n',
    );
    env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined &&
          !/^GIT_(AUTHOR|COMMITTER|CONFIG)_/.test(entry[0]),
      ),
    );
    // os.homedir() reads HOME on macOS and Linux, and USERPROFILE on Windows.
    env.HOME = configDir;
    env.USERPROFILE = configDir;
    env.XDG_CONFIG_HOME = configDir;
    env.GIT_CONFIG_NOSYSTEM = '1';
  }, 60_000);

  afterEach(async () => {
    await project.cleanup();
    await rm(configDir, { recursive: true, force: true });
  });

  describe('with a client', () => {
    beforeEach(async () => {
      transport = new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp', '--autocommit'],
        cwd: project.path,
        env,
        stderr: 'pipe',
      });
      stderr = '';
      transport.stderr?.on('data', (chunk) => (stderr += String(chunk)));
      client = new Client({ name: 'test-client', version: '1.0.0' });
      await client.connect(transport);
    }, 60_000);

    afterEach(async () => {
      await client.close();
    });

    it('lists the project of the folder', async () => {
      const { data } = await call('list_projects');
      expect(data.projects).toEqual([{ prefix: 'test', name: 'test' }]);
    });

    it('runs the tools as the local git user', async () => {
      // A tool fails without an authenticated user, so a write proves that the
      // stdio server names one. With --autocommit, the commit shows which user.
      const { isError, data } = await call('create_card', {
        projectPrefix: 'test',
        template: 'test/templates/page',
      });
      expect(isError).toBeFalsy();
      expect(data.created).toHaveLength(1);
      const listed = await call('list_cards', { projectPrefix: 'test' });
      expect(JSON.stringify(listed.data)).toContain(data.created[0].key);
      const { stdout } = await run('git', ['log', '-1', '--format=%an <%ae>'], {
        cwd: project.path,
        env,
      });
      expect(stdout.trim()).toBe('Stdio Tester <stdio-tester@example.com>');
    });

    it('keeps stderr empty for a valid project', async () => {
      await call('list_projects');
      expect(stderr).toBe('');
    });
  });

  // The tests below start a server of their own.

  it('expands a tilde in the project path', async () => {
    // An MCP client starts the command without a shell, so '~' arrives as it
    // is. Run from another folder, so that only the path finds the project.
    // A junction on Windows needs no extra privileges. Other systems ignore
    // the type.
    await symlink(project.path, join(configDir, 'project'), 'junction');
    const tildeClient = new Client({ name: 'test-client', version: '1.0.0' });
    await tildeClient.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp', '-p', '~/project'],
        cwd: configDir,
        env,
      }),
    );
    try {
      const result = await tildeClient.callTool({ name: 'list_projects' });
      const [content] = result.content as { type: string; text: string }[];
      expect(JSON.parse(content.text).projects).toEqual([
        { prefix: 'test', name: 'test' },
      ]);
    } finally {
      await tildeClient.close();
    }
  }, 60_000);

  it('finishes a write in flight when stdin closes, then exits', async () => {
    // -w: the file watchers must not keep the process alive either.
    const child = spawn(process.execPath, [bin, 'mcp', '--autocommit', '-w'], {
      cwd: project.path,
      env,
    });
    try {
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      const exited = new Promise<number | null>((resolve) =>
        child.on('close', (code) => resolve(code)),
      );
      const commits = async () =>
        Number(
          (
            await run('git', ['rev-list', '--count', 'HEAD'], {
              cwd: project.path,
              env,
            })
          ).stdout,
        );
      const before = await commits();
      // Ends stdin right after the write, before the server answers it.
      child.stdin.end(
        [
          {
            jsonrpc: '2.0',
            id: 0,
            method: 'initialize',
            params: {
              protocolVersion: '2025-06-18',
              capabilities: {},
              clientInfo: { name: 'test-client', version: '1.0.0' },
            },
          },
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'create_card',
              arguments: {
                projectPrefix: 'test',
                template: 'test/templates/page',
              },
            },
          },
        ]
          .map((r) => JSON.stringify(r) + '\n')
          .join(''),
      );
      expect(await exited).toBe(0);

      const response = stdout
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
        .find((message) => message.id === 1);
      expect(response.result.isError).toBeFalsy();
      const { created } = JSON.parse(response.result.content[0].text);
      expect(created).toHaveLength(1);
      expect(await commits()).toBe(before + 1);
      const { stdout: files } = await run(
        'git',
        ['show', '--name-only', '--format=', 'HEAD'],
        { cwd: project.path, env },
      );
      expect(files).toContain(created[0].key);
    } finally {
      child.kill();
    }
  }, 60_000);

  it('answers on stdout with one JSON-RPC message on each line, and exits when stdin closes', async () => {
    // Without the SDK client: it skips lines that are not JSON, and it also
    // signals the process on close. -w keeps file watchers open, which must
    // not keep the process alive. Nothing redirects the console, so this
    // shows that no package under the server prints: rendering the cards
    // below warns (an unresolved xref) and logs (a report's {{log}}), and
    // only the tool result and stderr show it.
    const child = spawn(process.execPath, [bin, 'mcp', '-w'], {
      cwd: project.path,
      env,
    });
    try {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      child.stderr.on('data', (chunk) => (stderr += String(chunk)));
      // 'close', not 'exit': output may still arrive after 'exit'.
      const exited = new Promise<number | null>((resolve) =>
        child.on('close', (code) => resolve(code)),
      );
      const getCard = (id: number, cardKey: string) => ({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name: 'get_card',
          arguments: { projectPrefix: 'test', cardKey },
        },
      });
      const requests = [
        {
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_projects', arguments: {} },
        },
        getCard(2, project.keys[1]),
        getCard(3, project.keys[2]),
      ];
      child.stdin.write(requests.map((r) => JSON.stringify(r) + '\n').join(''));
      // The get_card calls may answer in either order.
      await expect
        .poll(() => stdout.includes('"id":2') && stdout.includes('"id":3'), {
          timeout: 30_000,
        })
        .toBe(true);
      child.stdin.end();
      expect(await exited).toBe(0);

      const messages = stdout
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line));
      for (const message of messages) {
        expect(message.jsonrpc).toBe('2.0');
      }
      expect(messages.map((message) => message.id).sort()).toEqual([
        0, 1, 2, 3,
      ]);
      const card = (id: number) => {
        const { result } = messages.find((message) => message.id === id);
        expect(result.isError).toBeFalsy();
        return JSON.parse(result.content[0].text).card;
      };
      expect(card(2).warnings).toEqual([
        expect.objectContaining({ code: 'xref-unresolved' }),
      ]);
      expect(card(3).parsedContent).toContain('Reported');
      expect(stdout).not.toContain('report-log-marker');
      expect(stderr).toContain('report-log-marker');
    } finally {
      child.kill();
    }
  }, 60_000);
});
