// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '@cyberismo/data-handler';
import { createApp } from '../src/app.js';
import { MockAuthProvider, MOCK_ROLE_COOKIE } from '../src/auth/mock.js';
import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';
import {
  openTestWorkspace,
  directoryOf,
} from './helpers/open-test-workspace.js';

let project: BuiltProject;
let ws: Workspace;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  project = await buildProject({
    templates: [{ name: 'tpl', cards: [{ title: 'From template' }] }],
    cards: [{ title: 'Host' }],
  });
  ws = await openTestWorkspace(project.path);
  app = createApp(new MockAuthProvider(), directoryOf(ws));
});

afterEach(async () => {
  await project.cleanup();
});

const post = (key: string, body: unknown, role?: string) =>
  app.request(`/api/projects/test/cards/${key}/action`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(role ? { cookie: `${MOCK_ROLE_COOKIE}=${role}` } : {}),
    },
    body: JSON.stringify(body),
  });

const create = 'create(C, "test/templates/tpl") :- actionCard(C).';

describe('POST /cards/:key/action', () => {
  it('runs the posted programs on the card and answers with the created cards', async () => {
    const host = project.keys[0];
    const runAction = vi.spyOn(Object.getPrototypeOf(ws.cards), 'runAction');
    try {
      const response = await post(host, { programs: [create] });

      expect(response.status).toBe(200);
      expect(runAction.mock.calls).toEqual([[host, [create]]]);
      expect(await response.json()).toEqual({
        created: [{ key: expect.any(String), title: 'From template' }],
      });
    } finally {
      runAction.mockRestore();
    }
  });

  it('readers cannot run an action', async () => {
    const response = await post(
      project.keys[0],
      { programs: [create] },
      'reader',
    );
    expect(response.status).toBe(403);
  });

  it.each([
    ['no programs', {}],
    ['empty programs', { programs: [] }],
    ['an empty program', { programs: [''] }],
    ['a program that is not a string', { programs: [1] }],
  ])('refuses %s', async (_, body) => {
    expect((await post(project.keys[0], body)).status).toBe(400);
  });
});
