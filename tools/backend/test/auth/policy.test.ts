// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';
import type { ActionRequest } from '@cyberismo/model';
import { defaultPolicy } from '../../src/auth/policy.js';
import { setPolicy } from '../../src/overlay.js';
import { UserRole, type UserInfo } from '../../src/types.js';

const userOf = (role: UserRole): UserInfo => ({
  id: role,
  email: `${role}@example.com`,
  name: role,
  role,
});

const READ: ActionRequest = { action: 'project.read' };
const CARDS: ActionRequest = { action: 'cards.write' };
const CONFIG: ActionRequest = { action: 'configuration.write' };
const CREATE: ActionRequest = { action: 'projects.create' };

const allowed = (role: UserRole, prefix = 'p') => {
  const permits = defaultPolicy.project(userOf(role), prefix);
  return [READ, CARDS, CONFIG].map(permits);
};

afterEach(() => setPolicy({ readOnly: false, projects: {} }));

describe('defaultPolicy', () => {
  it.each([
    [UserRole.Reader, [true, false, false]],
    [UserRole.Editor, [true, true, false]],
    [UserRole.Admin, [true, true, true]],
    // Only the routes of auth/connector.ts let a connector change anything.
    [UserRole.Connector, [false, false, false]],
  ])('gives a %s their role in a project', (role, expected) => {
    expect(allowed(role)).toEqual(expected);
  });

  it('lets editors and admins create projects', () => {
    for (const role of Object.values(UserRole)) {
      expect(defaultPolicy.directory(userOf(role))(CREATE)).toBe(
        role === UserRole.Admin || role === UserRole.Editor,
      );
    }
  });

  it('lets only an admin create projects when the instance is frozen', () => {
    setPolicy({ readOnly: true, projects: {} });
    expect(defaultPolicy.directory(userOf(UserRole.Editor))(CREATE)).toBe(
      false,
    );
    expect(defaultPolicy.directory(userOf(UserRole.Admin))(CREATE)).toBe(true);
  });

  it('leaves anyone but an admin only reading a frozen project', () => {
    setPolicy({ readOnly: false, projects: { p: { readOnly: true } } });
    expect(allowed(UserRole.Editor)).toEqual([true, false, false]);
    expect(allowed(UserRole.Admin)).toEqual([true, true, true]);
    // Only that project.
    expect(allowed(UserRole.Editor, 'other')[1]).toBe(true);
  });

  it('gives an unknown role nothing', () => {
    for (const role of ['auditor', '__proto__', 'constructor']) {
      expect(allowed(role as UserRole)).toEqual([false, false, false]);
    }
  });

  it('freezes every project when the instance is read-only', () => {
    const permits = defaultPolicy.project(userOf(UserRole.Editor), 'p');
    expect(permits(CARDS)).toBe(true);
    // Read at each check, so a freeze applies to handles already open.
    setPolicy({ readOnly: true, projects: {} });
    expect(permits(CARDS)).toBe(false);
    expect(permits(READ)).toBe(true);
  });
});
