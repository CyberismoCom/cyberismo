// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { spawn } from 'node:child_process';
import { sep } from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';

/**
 * Project folders that hold content: what a project commits, rolls back and
 * reads from its history. Everything else is outside a project's history as
 * far as the app is concerned.
 */
export const CONTENT_PATHS = ['cardRoot', '.cards'];

// Suppress the credential prompt and Git Credential Manager popups.
let nonInteractiveApplied = false;

/**
 * Build a git client that cannot prompt.
 *
 * The flags go on `process.env`, not simple-git's `.env()`: that *replaces* the
 * child environment rather than extending it, stripping GIT_SSH_COMMAND,
 * SSH_AUTH_SOCK and GIT_CONFIG_* — and simple-git refuses to forward those
 * anyway. Inherited environment is the only route that carries them.
 *
 * simple-git strips inherited GIT_* variables it is not told to allow, so the
 * whole inherited environment is allowed through. Variables given in `env`
 * are added to a copy of it, taken when the client is built.
 */
export function createGit(options?: {
  /**
   * Repository the command runs inside. Omit for `clone` and `ls-remote`;
   * simple-git otherwise falls back to `process.cwd()`, a different repo.
   */
  baseDir?: string;
  timeout?: number;
  config?: string[];
  /** Variables each command gets on top of the inherited environment. */
  env?: Record<string, string>;
}): SimpleGit {
  if (!nonInteractiveApplied) {
    process.env.GIT_TERMINAL_PROMPT ??= '0';
    process.env.GCM_INTERACTIVE ??= 'never';
    nonInteractiveApplied = true;
  }
  const settings = {
    allowEnvironment: [
      ...Object.keys(process.env),
      ...Object.keys(options?.env ?? {}),
    ],
    ...(options?.timeout ? { timeout: { block: options.timeout } } : {}),
    // Git for Windows refuses paths over 260 characters unless told
    // otherwise, and nested cards in a module checked out under a project's
    // .temp exceed that. Other platforms ignore the setting.
    config: ['core.longpaths=true', ...(options?.config ?? [])],
    // Clones pass `-c core.symlinks=false`, which is not on simple-git's
    // list of known-safe keys.
    allowConfig: ['core.symlinks'],
  };
  const git = options?.baseDir
    ? simpleGit(options.baseDir, settings)
    : simpleGit(settings);
  return options?.env ? git.env({ ...process.env, ...options.env }) : git;
}

/**
 * Config that names the Cyberismo Bot as the identity git falls back to: the
 * committer of every commit and the author of those made for no one in
 * particular. Reflog entries need an identity too.
 */
export const BOT_IDENTITY = [
  'user.name=Cyberismo Bot',
  'user.email=bot@cyberismo.com',
];

/** 30s base, doubled in CI, plus a 50% bump on Windows. */
export function gitTimeout(): number {
  const baseTimeout = 30000;
  const isCI = process.env.CI;
  const isWindows = process.platform === 'win32';

  let timeout = baseTimeout;
  if (isCI) timeout *= 2;
  if (isWindows) timeout *= 1.5;

  return timeout;
}

/**
 * Path of a project folder inside its repository: '' when the project is the
 * repository root. A worktree holds the project at the same path.
 * @param git Client whose base folder is the project folder.
 */
export async function pathInRepo(git: SimpleGit): Promise<string> {
  const prefix = (await git.revparse(['--show-prefix'])).trim();
  return prefix.replace(/\/$/, '');
}

/**
 * A relative path in the form git names files in a commit, with '/' between
 * folders. Only the platform's own separator is converted: on Windows a
 * backslash always separates folders, elsewhere it can be part of a name.
 * @param path Relative path, as built with `path.join` or given by git.
 * @param separator Separator of the platform; for tests.
 */
export function toGitPath(path: string, separator: string = sep): string {
  return separator === '/' ? path : path.split(separator).join('/');
}

/**
 * Run a git command with input on stdin, or with an environment of its own,
 * neither of which simple-git can give, and return its output as bytes.
 * Rejects when git exits with an error, with git's own message.
 * @param cwd Folder to run git in.
 * @param args Arguments after 'git'.
 * @param input What to write to git's stdin.
 * @param env Environment of git; that of the process by default.
 */
export function gitWithInput(
  cwd: string,
  args: string[],
  input: string | Buffer,
  env?: NodeJS.ProcessEnv,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.longpaths=true', ...args], {
      cwd,
      timeout: gitTimeout(),
      ...(env && { env }),
    });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    // Git may exit before it has read all input; its exit code says why
    child.stdin.on('error', () => undefined);
    child.on('error', reject);
    child.on('close', (code, signal) =>
      code === 0
        ? resolve(Buffer.concat(chunks))
        : reject(
            new Error(
              `git ${args.join(' ')} failed (${signal ?? code}): ${Buffer.concat(errors).toString('utf-8').trim()}`,
            ),
          ),
    );
    child.stdin.end(input);
  });
}
