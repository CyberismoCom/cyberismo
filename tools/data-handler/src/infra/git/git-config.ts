// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { simpleGit, type SimpleGit } from 'simple-git';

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
 * whole inherited environment is allowed through.
 */
export function createGit(options?: {
  /**
   * Repository the command runs inside. Omit for `clone` and `ls-remote`;
   * simple-git otherwise falls back to `process.cwd()`, a different repo.
   */
  baseDir?: string;
  timeout?: number;
  config?: string[];
}): SimpleGit {
  if (!nonInteractiveApplied) {
    process.env.GIT_TERMINAL_PROMPT ??= '0';
    process.env.GCM_INTERACTIVE ??= 'never';
    nonInteractiveApplied = true;
  }
  const settings = {
    allowEnvironment: Object.keys(process.env),
    ...(options?.timeout ? { timeout: { block: options.timeout } } : {}),
    // Git for Windows refuses paths over 260 characters unless told
    // otherwise, and nested cards in a module checked out under a project's
    // .temp exceed that. Other platforms ignore the setting.
    config: ['core.longpaths=true', ...(options?.config ?? [])],
    // Clones pass `-c core.symlinks=false`, which is not on simple-git's
    // list of known-safe keys.
    allowConfig: ['core.symlinks'],
  };
  return options?.baseDir
    ? simpleGit(options.baseDir, settings)
    : simpleGit(settings);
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
