// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context, MiddlewareHandler } from 'hono';
import type { UserInfo } from '../types.js';
import type { AuthProvider } from '../auth/types.js';

// Extend Hono Context type to include our custom properties
declare module 'hono' {
  interface ContextVariableMap {
    user: UserInfo;
    tokenExp: number;
  }
}

/**
 * Create authentication middleware from an AuthProvider.
 * Validates the user and attaches user info to the context. What the user
 * may do is not decided here: the policy gives the permits the user's
 * workspace is opened with, and data-handler checks them.
 */
export function createAuthMiddleware(
  provider: AuthProvider,
): MiddlewareHandler {
  return async (c, next) => {
    const result = await provider.authenticate(c.req.raw);

    if (result) {
      const { exp, ...user } = result;
      c.set('user', user);
      c.set('tokenExp', exp);
    } else {
      // RFC 9728 §5.1: include resource_metadata in WWW-Authenticate
      // only for MCP routes, where the metadata document applies.
      const issuer = process.env.OIDC_ISSUER;
      if (issuer && c.req.path.startsWith('/mcp')) {
        const origin = new URL(issuer).origin;
        const resourceUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
        return c.json({ error: 'Unauthorized' }, 401, {
          'WWW-Authenticate': `Bearer resource_metadata="${resourceUrl}"`,
        });
      }
      return c.json({ error: 'Unauthorized' }, 401);
    }

    await next();
  };
}

/**
 * Get current user from context
 * Returns null if not authenticated
 */
export function getCurrentUser(c: Context): UserInfo | null {
  return c.get('user') || null;
}
