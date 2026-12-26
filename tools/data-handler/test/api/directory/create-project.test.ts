// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import { logToStream } from '@cyberismo/node-common/log';
import type { CreateProjectParams } from '@cyberismo/model';
import { Validate } from '../../../src/domain/validation/validate.js';
import { Checkout } from '../../../src/state/checkout/checkout.js';
import { createProject } from '../../../src/api/directory/create-project.js';
import { SYSTEM_ACTOR } from '../../../src/infra/tx/tx-record.js';
import {
  isolatedGitEnv,
  projectSnapshot,
} from '../../helpers/project-snapshot.js';
import { PERMIT_ALL } from '../../../src/api/authorization.js';
import { Modules } from '../../../src/api/modules.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cyberismo-create-'));
  for (const [name, value] of Object.entries(await isolatedGitEnv(root))) {
    vi.stubEnv(name, value);
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

// Offline: no default hub.
const createOffline = (path: string, params: CreateProjectParams) =>
  createProject(
    path,
    { ...params, skipDefaultHub: true },
    SYSTEM_ACTOR,
    PERMIT_ALL,
    {
      name: 'Bea',
      email: 'bea@example.com',
    },
  );

const config = (path: string) =>
  JSON.parse(
    readFileSync(join(path, '.cards', 'local', 'cardsConfig.json'), 'utf-8'),
  );

describe('createProject', () => {
  it('logs a hub fetch error and returns a warning without its text', async () => {
    const path = join(root, 'new');
    const error = Object.assign(
      new Error(
        "EACCES: permission denied, open '/srv/secret/moduleList.json'",
      ),
      { code: 'EACCES' },
    );
    vi.spyOn(Modules.prototype, 'fetchHubs').mockRejectedValueOnce(error);
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });

    let result;
    try {
      result = await createProject(
        path,
        { name: 'New', prefix: 'newp' },
        SYSTEM_ACTOR,
        PERMIT_ALL,
        { name: 'Bea', email: 'bea@example.com' },
      );
    } finally {
      logToStream({ stream: { write: () => {} } });
      vi.restoreAllMocks();
    }

    expect(result.warnings).toEqual([
      { code: 'hub-not-fetched', message: 'Could not fetch hub data - EACCES' },
    ]);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: 40,
        project: 'newp',
        err: expect.objectContaining({ message: error.message }),
      }),
    );
  });

  it('logs a .gitignore write error and returns a warning without its text, and creates the project', async () => {
    const path = join(root, 'new');
    // A folder where the file would go.
    await mkdir(join(path, '.gitignore'), { recursive: true });
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });

    let result;
    try {
      result = await createOffline(path, { name: 'New', prefix: 'newp' });
    } finally {
      logToStream({ stream: { write: () => {} } });
    }

    expect(config(path).cardKeyPrefix).toBe('newp');
    expect(result.failures).toEqual([]);
    expect(result.warnings).toEqual([
      {
        code: 'gitignore-not-written',
        message: 'Could not write .gitignore - EISDIR',
      },
    ]);
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: 'Could not write .gitignore',
        err: expect.objectContaining({
          message: expect.stringContaining(join(path, '.gitignore')),
        }),
      }),
    );
  });

  it('writes a valid project with the given values, committed as the actor', async () => {
    const path = join(root, 'new');

    const result = await createOffline(path, {
      name: 'New Project',
      prefix: 'newp',
      category: 'Development',
      description: 'A new project',
    });

    expect(config(path)).toEqual({
      schemaVersion: SCHEMA_VERSION,
      cardKeyPrefix: 'newp',
      name: 'New Project',
      category: 'Development',
      description: 'A new project',
      modules: [],
      hubs: [],
    });
    expect(existsSync(join(path, 'cardRoot'))).toBe(true);
    expect(result).toEqual({
      path,
      prefix: 'newp',
      failures: [],
      warnings: [],
    });
    const { commits, uncommitted } = await projectSnapshot(path);
    expect(commits?.[0]).toBe(
      'Bea <bea@example.com> | Cyberismo Bot <bot@cyberismo.com> | Initial commit',
    );
    expect(uncommitted).toEqual([]);
    expect(
      await Validate.getInstance().validate(path, () => new Checkout(path)),
    ).toBe('');
  });

  it('leaves out the category and description it is not given', async () => {
    const path = join(root, 'new');

    await createOffline(path, { name: 'New Project', prefix: 'newp' });

    expect(config(path)).not.toHaveProperty('category');
    expect(config(path).description).toBe('');
  });

  it.each([
    ['a missing prefix', 'new', { name: 'New', prefix: '' }, 'prefix must be'],
    [
      'a prefix too long',
      'new',
      { name: 'New', prefix: 'abcdefghijk' },
      'prefix must be',
    ],
    [
      'an uppercase prefix',
      'new',
      { name: 'New', prefix: 'Test' },
      'invalid prefix',
    ],
    [
      'an invalid name',
      'new',
      { name: 'New!', prefix: 'newp' },
      'invalid project name',
    ],
    [
      'a forbidden folder name',
      'lpt1',
      { name: 'New', prefix: 'newp' },
      'is invalid',
    ],
  ])('refuses %s, writing nothing', async (_, folder, params, message) => {
    const path = join(root, folder);

    await expect(createOffline(path, params)).rejects.toThrow(message);
    expect(existsSync(path)).toBe(false);
  });

  it('refuses a path that holds a project', async () => {
    const path = join(root, 'new');
    await createOffline(path, { name: 'New', prefix: 'newp' });

    await expect(
      createOffline(path, { name: 'Other', prefix: 'other' }),
    ).rejects.toThrow('Project already exists');
    expect(config(path).name).toBe('New');
  });
});
