// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// `cyberismo mcp`: the built binary serves the MCP server over stdio, as an
// MCP client such as Claude Code starts it.

import { execFile, spawn } from 'node:child_process';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MockAuthProvider } from '@cyberismo/backend';
import { localFolder } from '@cyberismo/data-handler';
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
      cards: [{ title: 'Alpha' }],
    });
    // The local user comes from git; pin it, so that the developer's own git
    // configuration does not matter. simple-git drops GIT_CONFIG_* from the
    // environment of git, so the pin is a home folder of its own.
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
    // Changeset worktrees go to the default folder under it: XDG on macOS
    // and Linux, the local application data folder on Windows.
    env.XDG_STATE_HOME = join(configDir, 'state');
    env.LOCALAPPDATA = join(configDir, 'state');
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

  it('works in changesets as the user of the app, with their folder from the environment', async () => {
    const changeSetsDir = await realpath(
      await mkdtemp(join(tmpdir(), 'cyberismo-changesets-')),
    );
    const changeSetsClient = new Client({
      name: 'test-client',
      version: '1.0.0',
    });
    await changeSetsClient.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp'],
        cwd: project.path,
        env: { ...env, CYBERISMO_CHANGESETS_DIR: changeSetsDir },
      }),
    );
    const git = async (...args: string[]) =>
      (await run('git', args, { cwd: project.path, env })).stdout.trim();
    try {
      const callTool = async (name: string, args: Record<string, unknown>) => {
        const result = await changeSetsClient.callTool({
          name,
          arguments: { projectPrefix: 'test', ...args },
        });
        const [content] = result.content as { type: string; text: string }[];
        expect(result.isError, content.text).toBeFalsy();
        return JSON.parse(content.text);
      };
      const { changeSet } = await callTool('start_changeset', {
        title: 'Work',
      });
      const branch = `cyberismo/changesets/${changeSet.id}`;
      expect(await git('worktree', 'list', '--porcelain')).toContain(
        `worktree ${changeSetsDir}`,
      );

      // The write lands in the changeset, not in the project.
      const head = await git('rev-parse', 'HEAD');
      const start = await git('rev-parse', branch);
      await callTool('edit_card_content', {
        cardKey: project.keys[0],
        content: 'In changeset',
      });
      expect(await git('rev-parse', 'HEAD')).toBe(head);
      expect(await git('status', '--porcelain')).toBe('');
      expect(await git('rev-parse', branch)).not.toBe(start);

      // The app's user works in the same changeset.
      const appUser = await new MockAuthProvider().authenticate(
        new Request('http://localhost/'),
      );
      const { directory } = await localFolder(project.path, {
        changeSets: { dir: changeSetsDir },
      });
      try {
        const changeSets = await directory.changeSets!('test', {
          kind: 'user',
          id: appUser!.id,
          name: appUser!.name,
        });
        expect((await changeSets!.active())?.id).toBe(changeSet.id);
      } finally {
        await directory.dispose?.();
      }
    } finally {
      await changeSetsClient.close();
      await rm(changeSetsDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }, 60_000);

  it('refuses a changeset setting in the environment that it cannot read', async () => {
    await expect(
      run(process.execPath, [bin, 'mcp'], {
        cwd: project.path,
        env: { ...env, CYBERISMO_CHANGESETS_MAX_OPEN: 'none' },
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        "CYBERISMO_CHANGESETS_MAX_OPEN must be a positive integer, not 'none'",
      ),
    });
  }, 60_000);

  it('fails to start with a changeset folder set that cannot be used', async () => {
    const dir = join(project.path, 'changesets');
    await expect(
      run(process.execPath, [bin, 'mcp'], {
        cwd: project.path,
        env: { ...env, CYBERISMO_CHANGESETS_DIR: dir },
      }),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        `The changeset folder must not be inside the folder of the projects: '${dir}'`,
      ),
    });
  }, 60_000);

  it('answers on stdout with one JSON message on each line, and exits when stdin closes', async () => {
    // Without the SDK client: it skips lines that are not JSON, and it also
    // signals the process on close. -w keeps file watchers open. Nothing on
    // this path writes to the console, so the test does not show that console
    // output goes to stderr.
    const child = spawn(process.execPath, [bin, 'mcp', '-w'], {
      cwd: project.path,
      env,
    });
    try {
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      const exited = new Promise<number | null>((resolve) =>
        child.on('exit', (code) => resolve(code)),
      );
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
      ];
      child.stdin.write(requests.map((r) => JSON.stringify(r) + '\n').join(''));
      await expect
        .poll(() => stdout.includes('"id":1'), { timeout: 10_000 })
        .toBe(true);
      child.stdin.end();
      expect(await exited).toBe(0);
      const lines = stdout.trimEnd().split('\n');
      expect(lines.map((line) => JSON.parse(line).id)).toEqual([0, 1]);
    } finally {
      child.kill();
    }
  }, 60_000);
});
