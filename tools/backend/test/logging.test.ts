// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What the server logs about the requests it answers.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectDirectory, Workspace } from '@cyberismo/data-handler';
import { logToStream } from '@cyberismo/node-common/log';

import { MockAuthProvider } from '../src/auth/mock.js';
import { roleApp } from './helpers/policy.js';
import {
  directoryOf,
  openTestWorkspace,
} from './helpers/open-test-workspace.js';
import { cleanupTempTestData, createTempTestData } from './test-utils.js';

// Bound to its target, so that a method can reach the handle's private state.
function bound<T extends object>(target: T, overrides: Partial<T>): T {
  return new Proxy(target, {
    get(object, property) {
      if (property in overrides) {
        return overrides[property as keyof T];
      }
      const value = Reflect.get(object, property, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

describe('request logging', () => {
  let path: string;
  let app: ReturnType<typeof roleApp>;
  let records: Record<string, unknown>[];

  beforeAll(async () => {
    path = await createTempTestData('decision-records');
    const real = directoryOf(await openTestWorkspace(path));
    // A project whose reads fail as a broken disk would.
    const directory = bound<ProjectDirectory>(real, {
      open: async (...args) =>
        bound<Workspace>(await real.open(...args), {
          consistent: async () => {
            throw new Error('disk on fire');
          },
        }),
    });
    app = roleApp(new MockAuthProvider(), directory);
  });

  afterAll(async () => {
    await cleanupTempTestData(path);
  });

  beforeEach(() => {
    records = [];
    logToStream({
      stream: { write: (line) => records.push(JSON.parse(line)) },
      level: 'trace',
    });
  });

  const errors = () =>
    records.filter((record) => (record.level as number) >= 50);

  it('logs a server fault once, with its stack', async () => {
    const response = await app.request('/api/projects/decision/project');

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: 'disk on fire',
      code: 'internal',
      message: 'disk on fire',
    });
    expect(errors()).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        method: 'GET',
        path: '/api/projects/decision/project',
        status: 500,
        err: expect.objectContaining({
          message: 'disk on fire',
          stack: expect.stringContaining('Error: disk on fire'),
        }),
      }),
    ]);
  });

  it.each([
    ['an unknown project', '/api/projects/nope/project', 404],
    [
      'a card that does not exist',
      '/api/projects/decision/cards/decision_999',
      404,
    ],
  ])('does not log %s as an error', async (_, url, status) => {
    const response = await app.request(url);

    expect(response.status).toBe(status);
    expect(errors()).toEqual([]);
  });
});
