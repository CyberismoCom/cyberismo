// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gitAuthor } from '../src/lib/git-author.js';

const local = { kind: 'user', id: 'local', name: 'Local user' };

let dir: string;

beforeEach(() => {
  // No user or system git configuration names anyone.
  dir = mkdtempSync(join(tmpdir(), 'cyberismo-git-author-'));
  vi.stubEnv('HOME', dir);
  vi.stubEnv('XDG_CONFIG_HOME', dir);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  writeFileSync(join(dir, 'gitconfig'), '');
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_COUNT', undefined);
  vi.stubEnv('GIT_CONFIG_PARAMETERS', undefined);
  vi.stubEnv('GIT_AUTHOR_NAME', '');
  vi.stubEnv('GIT_AUTHOR_EMAIL', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('gitAuthor', () => {
  it('is the git author when git names one', async () => {
    vi.stubEnv('GIT_AUTHOR_NAME', 'Ann');
    vi.stubEnv('GIT_AUTHOR_EMAIL', 'ann@example.com');

    expect(await gitAuthor(dir)).toEqual({
      actor: { kind: 'user', id: 'ann@example.com', name: 'Ann' },
      identity: { name: 'Ann', email: 'ann@example.com' },
    });
  });

  it('is the local actor when git names no one', async () => {
    expect(await gitAuthor(dir)).toEqual({ actor: local });
  });

  it('is the local actor when git cannot run in the folder', async () => {
    expect(await gitAuthor(join(dir, 'missing'))).toEqual({
      actor: local,
    });
  });
});
