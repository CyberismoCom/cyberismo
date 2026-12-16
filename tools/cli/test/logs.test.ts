// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// 'cyberismo logs', run as the built binary over a log folder of its own.

import { execFile } from 'node:child_process';
import {
  appendFile,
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
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest';

import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';
import { logEnv } from './log-env.js';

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
        { cwd, env: logEnv(state) },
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
    expect(basename(file)).toMatch(/^cyberismo-\d{4}-\d{2}-\d{2}\.log$/);
    expect(file.startsWith(state)).toBe(true);
  });

  it("prints the last records of the project, oldest first, across the days' files", async () => {
    // A project of its own: other tests log records of 'alpha' today.
    const gamma = await buildProject({ prefix: 'gamma' });
    onTestFinished(() => gamma.cleanup());
    await writeFile(
      join(folder, `cyberismo-${dayBefore(2)}.log`),
      [record('gamma', 'one'), record('gamma', 'two')].join('\n') + '\n',
    );
    await writeFile(
      join(folder, `cyberismo-${dayBefore(1)}.log`),
      [
        record('gamma', 'three'),
        record('beta', 'other project'),
        record('beta', 'nested', { ctx: { project: 'gamma' } }),
        'not json "project":"gamma"',
        record('gamma', 'four'),
      ].join('\n') + '\n',
    );

    const all = await cli(gamma.path, 'logs');
    expect(all.code).toBe(0);
    expect(messages(all.stdout)).toEqual(['one', 'two', 'three', 'four']);

    const last = await cli(gamma.path, 'logs', '-n', '3');
    expect(messages(last.stdout)).toEqual(['two', 'three', 'four']);

    const outside = await cli(state, 'logs', '-p', gamma.path, '-n', '1');
    expect(messages(outside.stdout)).toEqual(['four']);

    const any = await cli(state, 'logs', '-n', '1000');
    expect(any.code).toBe(0);
    expect(any.stdout).toContain('"msg":"other project"');
    expect(any.stdout).toContain('"msg":"four"');
  });

  it('lists no record of its own outside a project', async () => {
    await appendFile(
      join(folder, `cyberismo-${dayBefore(0)}.log`),
      record('beta', 'newest') + '\n',
    );
    for (let i = 0; i < 2; i++) {
      const { code, stdout } = await cli(state, 'logs', '-n', '1');
      expect(code).toBe(0);
      expect(messages(stdout)).toEqual(['newest']);
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    "fails rather than show no records when a log file can't be read",
    async () => {
      const file = join(folder, `cyberismo-${dayBefore(4)}.log`);
      await writeFile(file, record('alpha', 'hidden') + '\n');
      await chmod(file, 0);
      onTestFinished(() => rm(file, { force: true }));
      for (const args of [
        ['logs', '-n', '1000'],
        ['logs', 'report'],
      ]) {
        const { code, stdout, stderr } = await cli(state, ...args);
        expect(code).toBe(1);
        expect(stdout).toBe('');
        expect(stderr).toContain('permission denied');
        expect(stderr).toContain(file);
      }
    },
  );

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
    await cli(project.path, 'show', 'card', 'alpha_nope');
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
    expect(dirname(file)).toBe(folder);
    expect(basename(file)).toMatch(/^cyberismo-report-\d{4}-\d{2}-\d{2}\.txt$/);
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
});
