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

  it('logs a server fault with the ID it answers in X-Request-Id', async () => {
    const response = await app.request('/api/projects/decision/project');
    const id = response.headers.get('X-Request-Id');

    expect(id).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(errors()).toEqual([
      expect.objectContaining({ msg: 'Request failed', requestId: id }),
    ]);
  });

  it.each<[string, string, RequestInit | undefined, number]>([
    ['a success', '/api/config', undefined, 200],
    [
      'a request the zod contract refuses',
      '/api/projects/decision/calculations',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"identifier": 1}',
      },
      400,
    ],
    ['an unknown API path', '/api/nope', undefined, 404],
  ])('answers %s with a new ID each time', async (_, url, init, status) => {
    const first = await app.request(url, init);
    const second = await app.request(url, init);

    expect(first.status).toBe(status);
    const id = first.headers.get('X-Request-Id');
    expect(id).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(second.headers.get('X-Request-Id')).not.toBe(id);
  });

  it('logs an ingress request ID as ingressId, and does not reuse it', async () => {
    const response = await app.request('/api/projects/decision/project', {
      headers: { 'X-Request-Id': 'ingress-1234' },
    });
    const id = response.headers.get('X-Request-Id');

    expect(id).not.toBe('ingress-1234');
    expect(errors()).toEqual([
      expect.objectContaining({ requestId: id, ingressId: 'ingress-1234' }),
    ]);
  });

  it('keeps the first 200 characters of an ingress request ID', async () => {
    const ingressId = 'a'.repeat(300);
    await app.request('/api/projects/decision/project', {
      headers: { 'X-Request-Id': ingressId },
    });

    expect(errors()).toEqual([
      expect.objectContaining({ ingressId: ingressId.slice(0, 200) }),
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
