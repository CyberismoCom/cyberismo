// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context, MiddlewareHandler } from 'hono';
import { setCookie } from 'hono/cookie';
import type { UserInfo } from '../types.js';
import type { AuthProvider, AuthResult } from './types.js';
import type { AccessPolicy } from './policy.js';
import type { Permits } from '@cyberismo/data-handler';
import { actionCovers } from '@cyberismo/model';

export interface MockUserConfig {
  name?: string;
  email?: string;
  roster?: boolean;
}

export const MOCK_ROLE_COOKIE = 'mock-role';
export const MOCK_USER_COOKIE = 'mock-user';
export const MOCK_EXP_COOKIE = 'mock-exp';
export const MOCK_AS_PARAM = 'as';
const RESET_VALUE = 'default';
const MAX_TTL_SECONDS = 86_400;
// Mock sessions do not expire. Saying so with a distant deadline rather than
// no deadline keeps `exp` total for every consumer: it is far beyond the
// 30-minute stream lifetime, so computeLifetimeMs() min()s it away and
// rotation still falls to the jitter, exactly as an absent one did.
const NO_EXPIRY_SECONDS = 100 * 365 * 24 * 60 * 60;

function noExpiry(): number {
  return Math.floor(Date.now() / 1000) + NO_EXPIRY_SECONDS;
}

/** The roles the mock users can take (`?role=`), for `mockRolePolicy`. */
export const MockRole = {
  Admin: 'admin',
  Editor: 'editor',
  Reader: 'reader',
  Connector: 'connector',
} as const;
export type MockRole = (typeof MockRole)[keyof typeof MockRole];

/** A mock user, with the role `mockRolePolicy` goes by. */
export interface MockUserInfo extends UserInfo {
  role: MockRole;
}

const ROLES: ReadonlySet<string> = new Set(Object.values(MockRole));

type MockUser = MockUserInfo;

// Opt-in: `cyberismo app` ships mock auth, where a roster identity would forge
// git commit authorship. Dev and e2e need several users in one backend process.
const MOCK_USERS = new Map<string, MockUser>([
  [
    'alice',
    {
      id: 'mock-user-alice',
      name: 'Alice',
      email: 'alice@example.com',
      role: MockRole.Admin,
    },
  ],
  [
    'bob',
    {
      id: 'mock-user-bob',
      name: 'Bob',
      email: 'bob@example.com',
      role: MockRole.Editor,
    },
  ],
  [
    'carol',
    {
      id: 'mock-user-carol',
      name: 'Carol',
      email: 'carol@example.com',
      role: MockRole.Reader,
    },
  ],
]);

function parseRole(value: string | null | undefined): MockRole | null {
  const role = value?.toLowerCase();
  return role && ROLES.has(role) ? (role as MockRole) : null;
}

/** The user as the mock gives them: a connector acts as one. */
function withRole(user: UserInfo, role: MockRole): MockUserInfo {
  const identity: MockUserInfo = { ...user, role };
  delete identity.kind;
  if (role === MockRole.Connector) identity.kind = 'connector';
  return identity;
}

function parseUser(value: string | null | undefined): MockUser | null {
  if (!value) return null;
  return MOCK_USERS.get(value.toLowerCase()) ?? null;
}

/** An unreadable deadline is dropped rather than treated as long past, which
 * would lock the user out with no request left to clear the cookie. */
function parseExpiry(value: string | null | undefined): number | null {
  const exp = Number(value);
  return value && Number.isInteger(exp) && exp > 0 ? exp : null;
}

/** Seconds from now to the absolute epoch-second deadline to store. */
function toDeadline(value: string): string | null {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds <= 0) return null;
  if (seconds > MAX_TTL_SECONDS) return null;
  return String(Math.floor(Date.now() / 1000) + seconds);
}

function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

function applyOverride(
  c: Context,
  override: string | null,
  cookieName: string,
  toCookieValue: (value: string) => string | null,
): void {
  if (!override) return;
  if (override.toLowerCase() === RESET_VALUE) {
    setCookie(c, cookieName, '', { path: '/', maxAge: 0 });
    return;
  }
  const value = toCookieValue(override);
  if (value === null) return;
  setCookie(c, cookieName, value, { path: '/', sameSite: 'Lax' });
}

export class MockAuthProvider implements AuthProvider {
  private readonly userConfig: MockUserConfig;

  constructor(config?: MockUserConfig) {
    this.userConfig = config ?? {};
  }

  async authenticate(req: Request): Promise<AuthResult | null> {
    const cookies = req.headers.get('cookie');
    const cookieRole = parseRole(readCookie(cookies, MOCK_ROLE_COOKIE));
    if (this.userConfig.roster) {
      // One-shot: a second identity from inside a tab already signed in as
      // someone else, so neither the cookie nor the role override applies.
      const asUser = parseUser(
        new URL(req.url).searchParams.get(MOCK_AS_PARAM),
      );
      if (asUser) return { ...withRole(asUser, asUser.role), exp: noExpiry() };
    }
    const rosterUser = this.userConfig.roster
      ? parseUser(readCookie(cookies, MOCK_USER_COOKIE))
      : null;
    const expiry = this.userConfig.roster
      ? parseExpiry(readCookie(cookies, MOCK_EXP_COOKIE))
      : null;
    if (expiry !== null && expiry * 1000 <= Date.now()) return null;
    const exp = expiry ?? noExpiry();

    const identity: MockUserInfo = rosterUser ?? {
      id: 'mock-user',
      email: this.userConfig.email ?? 'admin@cyberismo.local',
      name: this.userConfig.name ?? 'Local Admin',
      role: MockRole.Admin,
    };
    return { ...withRole(identity, cookieRole ?? identity.role), exp };
  }

  /**
   * Turns ?role= and, with the roster on, ?user= and ?ttl= into cookies;
   * "default" clears. ?ttl= seconds gives the session an expiry, which is
   * what drives stream rotation and the 401 that follows it.
   */
  cookieMiddleware(): MiddlewareHandler {
    return async (c, next) => {
      const params = new URL(c.req.url).searchParams;
      applyOverride(c, params.get('role'), MOCK_ROLE_COOKIE, (value) =>
        parseRole(value) ? value.toLowerCase() : null,
      );
      if (this.userConfig.roster) {
        applyOverride(c, params.get('user'), MOCK_USER_COOKIE, (value) =>
          parseUser(value) ? value.toLowerCase() : null,
        );
        applyOverride(c, params.get('ttl'), MOCK_EXP_COOKIE, toDeadline);
      }
      await next();
    };
  }
}

/** An action a mock role may take, or a group of them ('*' is every action). */
export type Grant = string;

/** What each mock role may do under `mockRolePolicy`. */
export const MOCK_ROLE_GRANTS: Record<MockRole, readonly Grant[]> = {
  [MockRole.Reader]: ['project.read'],
  [MockRole.Editor]: ['project.read', 'cards.write', 'projects.create'],
  [MockRole.Admin]: ['*'],
  // Nothing but the connector routes.
  [MockRole.Connector]: [],
};

/** The mock role of a user; none for a user the mock did not give. */
export function mockRoleOf(user: UserInfo): MockRole | undefined {
  const role = (user as Partial<MockUserInfo>).role;
  return typeof role === 'string' && ROLES.has(role) ? role : undefined;
}

function permitsOf(user: UserInfo): Permits {
  const role = mockRoleOf(user);
  const grants: readonly Grant[] = role ? MOCK_ROLE_GRANTS[role] : [];
  return (request) =>
    grants.some((grant) => actionCovers(grant, request.action));
}

/**
 * A policy for trying the app as the mock users' roles (`?role=`), as the
 * development server and the end-to-end tests do: each role may take the
 * actions of MOCK_ROLE_GRANTS, and a connector, on its routes, may change
 * the configuration. It is not a default: a server given no policy allows
 * everything.
 */
export const mockRolePolicy: AccessPolicy = {
  project: (user) => permitsOf(user),
  directory: (user) => permitsOf(user),
  connectorRoutes: (user, prefix) =>
    mockRoleOf(user) === MockRole.Connector
      ? (request) => request.action === 'configuration.write'
      : mockRolePolicy.project(user, prefix),
};
