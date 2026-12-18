// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// What the server logs about the requests it answers.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectDirectory, Workspace } from '@cyberismo/data-handler';
import { getLogger, logToStream } from '@cyberismo/node-common/log';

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
  let unopenable: ReturnType<typeof roleApp>;
  let logging: ReturnType<typeof roleApp>;
  let creating: ReturnType<typeof roleApp>;
  let leaking: ReturnType<typeof roleApp>;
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
    unopenable = roleApp(
      new MockAuthProvider(),
      bound<ProjectDirectory>(real, {
        open: async () => {
          throw new Error('cannot reopen');
        },
      }),
    );
    // Logs while the project opens and while the route reads it.
    const logger = getLogger({ module: 'test' });
    logging = roleApp(
      new MockAuthProvider(),
      bound<ProjectDirectory>(real, {
        open: async (...args) => {
          logger.info('opening');
          return bound<Workspace>(await real.open(...args), {
            consistent: async () => {
              logger.info('reading');
              throw new Error('disk on fire');
            },
          });
        },
      }),
    );
    // A folder of projects whose new projects fail as a full disk would.
    creating = roleApp(
      new MockAuthProvider(),
      bound<ProjectDirectory>(real, {
        create: async () => {
          throw new Error('disk full');
        },
      }),
      undefined,
      undefined,
      path,
    );
    // A project whose reads fail with an error that quotes a credential.
    leaking = roleApp(
      new MockAuthProvider(),
      bound<ProjectDirectory>(real, {
        open: async (...args) =>
          bound<Workspace>(await real.open(...args), {
            consistent: async () => {
              throw new Error(
                "Hub 'https://user:secret-token@hub.test/' already exists",
              );
            },
          }),
      }),
    );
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

  it('logs a server fault once, with its stack and project', async () => {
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
        project: 'decision',
        err: expect.objectContaining({
          message: 'disk on fire',
          stack: expect.stringContaining('Error: disk on fire'),
        }),
      }),
    ]);
  });

  it('logs a server fault in a static site export too', async () => {
    const response = await app.request(
      '/api/projects/decision/project',
      undefined,
      // The env key toSSG sets on the requests it makes; hono does not export it.
      { HONO_SSG_CONTEXT: true },
    );

    expect(response.status).toBe(500);
    expect(errors()).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        err: expect.objectContaining({ message: 'disk on fire' }),
      }),
    ]);
  });

  it('logs a server fault without the credentials its error quotes', async () => {
    const response = await leaking.request('/api/projects/decision/project');

    expect(response.status).toBe(500);
    expect(errors()).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        err: expect.objectContaining({
          message: "Hub 'https://hub.test/' already exists",
        }),
      }),
    ]);
    expect(JSON.stringify(records)).not.toContain('secret-token');
  });

  it('logs a project that fails to open with its project', async () => {
    const response = await unopenable.request('/api/projects/decision/project');

    expect(response.status).toBe(500);
    expect(errors()).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        status: 500,
        project: 'decision',
        err: expect.objectContaining({ message: 'cannot reopen' }),
      }),
    ]);
  });

  it("logs opening the project and the route's work with its project", async () => {
    await logging.request('/api/projects/decision/project');

    const logged = records.filter((record) => record.module === 'test');
    expect(logged).toEqual([
      expect.objectContaining({ msg: 'opening', project: 'decision' }),
      expect.objectContaining({ msg: 'reading', project: 'decision' }),
    ]);
  });

  it('logs a failed project creation with the new project', async () => {
    const response = await creating.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'New Project', prefix: 'newproj' }),
    });

    expect(response.status).toBe(500);
    expect(errors()).toEqual([
      expect.objectContaining({
        msg: 'Request failed',
        project: 'newproj',
        err: expect.objectContaining({ message: 'disk full' }),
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
