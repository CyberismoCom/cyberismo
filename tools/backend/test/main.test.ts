// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The standalone server as a host runs it: its stdout is the log stream.

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const backend = join(import.meta.dirname, '..');

// Starts the server; `listening` resolves with its port, or rejects if it exits.
function start(env: Record<string, string | undefined>, args: string[] = []) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/main.ts', ...args],
    {
      cwd: backend,
      env: {
        ...process.env,
        AUTH_MODE: 'mock',
        CYBERISMO_E2E_OSPORT: 'true',
        LOG_LEVEL: undefined,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  const output = { stdout: '', stderr: '' };
  child.stdout!.on('data', (chunk) => (output.stdout += String(chunk)));
  child.stderr!.on('data', (chunk) => (output.stderr += String(chunk)));
  // Resolves once stderr holds `text`.
  const printed = (text: string) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (output.stderr.includes(text)) {
          child.stderr!.off('data', check);
          resolve();
        }
      };
      child.stderr!.on('data', check);
      check();
    });
  // 'close', not 'exit': it waits until stdout and stderr are read.
  const exited = new Promise<number | null>((resolve) =>
    child.on('close', (code) => resolve(code)),
  );
  const listening = new Promise<number>((resolve, reject) => {
    child.on('message', (message) =>
      resolve((message as { port: number }).port),
    );
    child.on('exit', () => reject(new Error(`exited: ${output.stderr}`)));
  });
  listening.catch(() => {});
  const stop = async () => {
    child.kill();
    await exited;
  };
  return { output, exited, listening, printed, stop };
}

// Every line of stdout must be a record; stderr mixes in plain messages.
const records = (text: string, strict = true) =>
  text
    .trim()
    .split('\n')
    .filter((line) => strict || line.startsWith('{'))
    .map((line) => JSON.parse(line));

// A folder skipped for its configuration, and a project that fails to load.
function addBrokenFolders(projects: string) {
  for (const [name, config] of [
    ['skipped', {}],
    ['broken', { cardKeyPrefix: 'broken', name: 'broken' }],
  ] as const) {
    mkdirSync(join(projects, name, '.cards', 'local'), { recursive: true });
    mkdirSync(join(projects, name, 'cardRoot'));
    writeFileSync(
      join(projects, name, '.cards', 'local', 'cardsConfig.json'),
      JSON.stringify(config),
    );
  }
}

describe('main', () => {
  let projects: string;

  beforeEach(() => {
    projects = mkdtempSync(join(tmpdir(), 'cyberismo-main-'));
  });

  afterEach(() => {
    rmSync(projects, { recursive: true, force: true });
  });

  it('logs JSON lines on stdout at info by default, and prints its URL on stderr', async () => {
    const server = start({ npm_config_project_path: projects });
    let port: number;
    try {
      port = await server.listening;
      await server.printed('Running Cyberismo app');
    } finally {
      await server.stop();
    }

    expect(records(server.output.stdout)).toContainEqual(
      expect.objectContaining({ level: 30, msg: 'Listening', port }),
    );
    expect(server.output.stderr).toContain(
      `Running Cyberismo app on http://localhost:${port}\n`,
    );
  }, 60_000);

  it('logs the folders it skipped and the projects that failed to load', async () => {
    addBrokenFolders(projects);
    const server = start({ npm_config_project_path: projects });
    try {
      await server.listening;
      await server.printed('Running Cyberismo app');
    } finally {
      await server.stop();
    }

    const logged = records(server.output.stdout);
    // Each once: what the server logs above info is these two.
    expect(
      logged.filter(
        (record) => record.module === 'server' && record.level >= 40,
      ),
    ).toEqual([
      expect.objectContaining({
        level: 40,
        code: 'invalid-project-folder',
        msg: expect.stringContaining('Skipped the folder'),
      }),
      expect.objectContaining({
        level: 50,
        project: 'broken',
        msg: 'Failed to load the project',
        errors: [expect.stringContaining('Failed to load project')],
      }),
    ]);
    expect(server.output.stderr).not.toContain('Skipped the folder');
    expect(server.output.stderr).not.toContain('Failed to load project');
  }, 60_000);

  it('logs to stderr when exporting, next to its messages', async () => {
    addBrokenFolders(projects);
    // Only projects that fail to load: it stops before writing the site.
    const { output, exited } = start({ npm_config_project_path: projects }, [
      '--export',
    ]);

    expect(await exited).toBe(1);
    expect(output.stdout).toBe('');
    expect(records(output.stderr, false)).not.toEqual([]);
    expect(output.stderr).toContain('Warning: Skipped the folder');
    expect(output.stderr).toContain('Failed to load project');
  }, 60_000);

  it.each(['WARN', 'silent'])(
    'logs only from LOG_LEVEL up: %s',
    async (level) => {
      const server = start({
        LOG_LEVEL: level,
        npm_config_project_path: projects,
      });
      try {
        await server.listening;
      } finally {
        await server.stop();
      }

      expect(server.output.stdout).toBe('');
    },
    60_000,
  );

  it('stops with a message on stderr at an unknown LOG_LEVEL', async () => {
    const { output, exited } = start({
      LOG_LEVEL: 'loud',
      npm_config_project_path: projects,
    });

    expect(await exited).toBe(1);
    expect(output.stdout).toBe('');
    expect(output.stderr).toContain('Fatal: Unknown LOG_LEVEL "loud".');
  }, 60_000);
});
