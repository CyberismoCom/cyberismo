// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// 'cyberismo logs', run as the built binary over a log folder of its own.

import { execFile } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';

const bin = join(import.meta.dirname, '..', 'bin', 'run');

let state: string;
let folder: string;
let project: BuiltProject;

function cli(cwd: string, ...args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve) => {
      execFile(
        process.execPath,
        [bin, ...args],
        {
          cwd,
          env: {
            ...process.env,
            XDG_STATE_HOME: state,
            LOCALAPPDATA: state,
            // macOS keeps logs under the home folder.
            ...(process.platform === 'darwin' && { HOME: state }),
          },
        },
        (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, stdout, stderr }),
      );
    },
  );
}

const record = (project: string, msg: string, extra: object = {}) =>
  JSON.stringify({
    level: 30,
    time: 0,
    module: 'test',
    project,
    msg,
    ...extra,
  });

// YYYY-MM-DD in local time, `days` before today.
function dayBefore(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

const messages = (stdout: string) =>
  stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).msg);

describe('cyberismo logs', { timeout: 60000 }, () => {
  beforeAll(async () => {
    state = await mkdtemp(join(tmpdir(), 'cyberismo-logs-'));
    project = await buildProject({ prefix: 'alpha', cards: [{ title: 'A' }] });
    const config = join(project.path, '.cards', 'local', 'cardsConfig.json');
    const settings = JSON.parse(await readFile(config, 'utf8'));
    settings.modules = [
      {
        name: 'base',
        location: 'https://someone:s3cret@example.com/base.git',
        version: '1.2.0',
      },
    ];
    await writeFile(config, JSON.stringify(settings));
    const { stdout } = await cli(project.path, 'logs', '--path');
    // The records below are written there, never next to the tests.
    expect(isAbsolute(stdout.trim())).toBe(true);
    folder = dirname(stdout.trim());
  });

  afterAll(async () => {
    await project.cleanup();
    await rm(state, { recursive: true, force: true });
  });

  it("--path prints today's file in the log folder", async () => {
    const { code, stdout } = await cli(project.path, 'logs', '--path');
    expect(code).toBe(0);
    const file = stdout.trim();
    expect(basename(file)).toBe(`cyberismo-${dayBefore(0)}.log`);
    expect(file.startsWith(state)).toBe(true);
  });

  it("prints the last records of the project, oldest first, across the days' files", async () => {
    await writeFile(
      join(folder, `cyberismo-${dayBefore(2)}.log`),
      [record('alpha', 'one'), record('alpha', 'two')].join('\n') + '\n',
    );
    await writeFile(
      join(folder, `cyberismo-${dayBefore(1)}.log`),
      [
        record('alpha', 'three'),
        record('beta', 'other project'),
        record('beta', 'nested', { ctx: { project: 'alpha' } }),
        'not json "project":"alpha"',
        record('alpha', 'four'),
      ].join('\n') + '\n',
    );

    const all = await cli(project.path, 'logs');
    expect(all.code).toBe(0);
    expect(messages(all.stdout)).toEqual(['one', 'two', 'three', 'four']);

    const last = await cli(project.path, 'logs', '-n', '3');
    expect(messages(last.stdout)).toEqual(['two', 'three', 'four']);

    const outside = await cli(state, 'logs', '-p', project.path, '-n', '1');
    expect(messages(outside.stdout)).toEqual(['four']);

    const any = await cli(state, 'logs', '-n', '1000');
    expect(any.code).toBe(0);
    expect(any.stdout).toContain('"msg":"other project"');
    expect(any.stdout).toContain('"msg":"four"');
  });

  it("refuses to show records in a project whose configuration can't be read", async () => {
    const broken = await mkdtemp(join(tmpdir(), 'cyberismo-broken-'));
    try {
      await mkdir(join(broken, '.cards', 'local'), { recursive: true });
      await writeFile(join(broken, '.cards', 'local', 'cardsConfig.json'), '{');
      for (const args of [['logs'], ['logs', 'report']]) {
        const { code, stdout, stderr } = await cli(broken, ...args);
        expect(code).toBe(1);
        expect(stdout).toBe('');
        expect(stderr).toContain(
          'Cannot read the configuration of the project',
        );
      }
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });

  it("--request prints one request's records, of any project, in either form of its ID", async () => {
    await writeFile(
      join(folder, `cyberismo-${dayBefore(4)}.log`),
      [
        record('alpha', 'request started', { requestId: '7F3K-92QD' }),
        record('alpha', 'another request', { requestId: '7F3K-92QE' }),
        JSON.stringify({
          level: 50,
          msg: 'request failed',
          requestId: '7F3K-92QD',
        }),
      ].join('\n') + '\n',
    );

    // In a project too: its record without a project is one of them.
    for (const id of ['7F3K-92QD', '7F3K92QD', '7f3k-92qd']) {
      const { code, stdout, stderr } = await cli(
        project.path,
        'logs',
        '--request',
        id,
      );
      expect(code).toBe(0);
      expect(messages(stdout)).toEqual(['request started', 'request failed']);
      expect(stderr).not.toContain('Warning');
    }

    const invalid = await cli(state, 'logs', '--request', '7F3K-92Q');
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toContain('Not a request ID');
  });

  it.each([
    [
      'of more than one project',
      [
        record('alpha', 'in alpha', { requestId: 'AAAA-0001' }),
        record('beta', 'in beta', { requestId: 'AAAA-0001' }),
      ],
    ],
    [
      'more than a day apart',
      [
        record('alpha', 'first', { requestId: 'AAAA-0001', time: 0 }),
        record('alpha', 'second', {
          requestId: 'AAAA-0001',
          time: 2 * 24 * 60 * 60 * 1000,
        }),
      ],
    ],
  ])(
    '--request warns, in a report too, that records %s may be of several requests',
    async (_, lines) => {
      const file = join(folder, `cyberismo-${dayBefore(5)}.log`);
      await writeFile(file, lines.join('\n') + '\n');
      try {
        const { code, stdout, stderr } = await cli(
          state,
          'logs',
          '--request',
          'AAAA-0001',
        );
        expect(code).toBe(0);
        expect(messages(stdout)).toHaveLength(2);
        expect(stderr).toContain('may be of different requests');

        const report = await cli(
          state,
          'logs',
          '--request',
          'AAAA-0001',
          'report',
        );
        expect(report.code).toBe(0);
        expect(report.stderr).toContain('may be of different requests');
      } finally {
        await rm(file);
      }
    },
  );

  it("shows a failed command's records, its failure among them", async () => {
    const failed = await cli(project.path, 'show', 'card', 'alpha_nope');
    expect(failed.code).toBe(1);
    const { stdout } = await cli(project.path, 'logs', '-n', '1');
    expect(JSON.parse(stdout)).toMatchObject({
      project: 'alpha',
      module: 'cli',
      msg: 'Command failed',
    });
  });

  it('writes a report in the log folder with the versions, the project and its records, without URL credentials', async () => {
    await writeFile(
      join(folder, `cyberismo-${dayBefore(3)}.log`),
      record('alpha', 'Remote URL updated', {
        url: "https://user:t0k'en@x@example.com/project.git",
      }) + '\n',
    );
    const { code, stdout } = await cli(
      state,
      'logs',
      'report',
      '-p',
      project.path,
    );
    expect(code).toBe(0);
    const file = stdout.trim();
    expect(file).toBe(join(folder, `cyberismo-report-${dayBefore(0)}.txt`));
    const report = await readFile(file, 'utf8');
    expect(report).toMatch(
      /^cyberismo version: \d+\.\d+\.\d+\nSchema version: \d+$/m,
    );
    expect(report).toContain(`Node: ${process.version}\n`);
    expect(report).toMatch(/^OS: .+$/m);
    expect(report).toContain('Project: alpha\n');
    expect(report).toMatch(/^Project schema version: \d+$/m);
    expect(report).toContain(
      'Modules:\n  base 1.2.0 https://***@example.com/base.git\n',
    );
    expect(report).toContain('"url":"https://***@example.com/project.git"');
    expect(report).toContain('"msg":"Command failed"');
    expect(report).not.toContain('other project');
    expect(report).not.toMatch(/s3cret|t0k|someone|user:/);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps a report only for its owner when it rewrites one',
    async () => {
      const file = join(folder, `cyberismo-report-${dayBefore(0)}.txt`);
      await writeFile(file, 'old');
      await chmod(file, 0o644);
      const { code } = await cli(state, 'logs', 'report', '-p', project.path);
      expect(code).toBe(0);
      const handle = await open(file);
      try {
        expect((await handle.stat()).mode & 0o777).toBe(0o600);
        expect(await handle.readFile('utf8')).toContain('Project: alpha\n');
      } finally {
        await handle.close();
      }
    },
  );

  it("writes a report with a request's records, with '--request'", async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'cyberismo-report-'));
    try {
      const { code, stdout } = await cli(
        cwd,
        'logs',
        '--request',
        '7F3K-92QD',
        'report',
        '-p',
        project.path,
      );
      expect(code).toBe(0);
      const report = await readFile(stdout.trim(), 'utf8');
      expect(report).toContain('Project: alpha\n');
      expect(report).toContain('Last 2 log records of request 7F3K-92QD:\n');
      expect(report).toContain('"msg":"request failed"');
      expect(report).not.toContain('"msg":"Command failed"');
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
