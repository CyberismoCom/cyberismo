// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import {
  createAuthMiddleware,
  getCurrentUser,
} from '../../src/middleware/auth.js';
import { MockRole, type MockUserInfo } from '../../src/auth/mock.js';
import type { UserInfo } from '../../src/types.js';
import type { AuthProvider } from '../../src/auth/types.js';
import { setPolicy } from '../helpers/policy.js';

const adminUser: MockUserInfo = {
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  role: MockRole.Admin,
};

const editorUser: MockUserInfo = {
  id: 'editor-1',
  email: 'editor@example.com',
  name: 'Editor',
  role: MockRole.Editor,
};

function mockProvider(user: MockUserInfo | null): AuthProvider {
  return { authenticate: vi.fn().mockResolvedValue(user) };
}

describe('createAuthMiddleware', () => {
  it('sets user on context when auth succeeds', async () => {
    const app = new Hono();
    app.use('*', createAuthMiddleware(mockProvider(adminUser)));
    app.get('/api/test', (c) => c.json(c.get('user')));

    const res = await app.request('/api/test');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(adminUser);
  });

  it('leaves the role as authenticated when the instance is read-only', async () => {
    // The freeze is the policy's: it limits the permits, not the user.
    setPolicy({ readOnly: true, projects: {} });
    try {
      const app = new Hono();
      app.use('*', createAuthMiddleware(mockProvider(editorUser)));
      app.get('/api/test', (c) => c.json(c.get('user')));
      const res = await app.request('/api/test');
      expect(await res.json()).toEqual(editorUser);
    } finally {
      setPolicy({ readOnly: false, projects: {} });
    }
  });

  it('returns 401 for unauthenticated /api/* requests', async () => {
    const app = new Hono();
    app.use('*', createAuthMiddleware(mockProvider(null)));
    app.get('/api/test', (c) => c.json({ ok: true }));

    const res = await app.request('/api/test');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });
});

describe('getCurrentUser', () => {
  it('returns user from context', async () => {
    const app = new Hono();
    let result: UserInfo | null = null;
    app.use('*', async (c, next) => {
      c.set('user', adminUser);
      await next();
    });
    app.get('/test', (c) => {
      result = getCurrentUser(c);
      return c.text('ok');
    });
    await app.request('/test');
    expect(result).toEqual(adminUser);
  });

  it('returns null when no user', async () => {
    const app = new Hono();
    let result: UserInfo | null = adminUser;
    app.get('/test', (c) => {
      result = getCurrentUser(c);
      return c.text('ok');
    });
    await app.request('/test');
    expect(result).toBeNull();
  });
});
