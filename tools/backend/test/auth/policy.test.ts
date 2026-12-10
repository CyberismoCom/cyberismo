// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { ActionRequest } from '@cyberismo/model';
import { allowAll } from '../../src/auth/policy.js';
import { mockRolePolicy } from '../../src/auth/mock.js';
import { MockRole, type MockUserInfo } from '../../src/auth/mock.js';

const userOf = (role: MockRole): MockUserInfo => ({
  id: role,
  email: `${role}@example.com`,
  name: role,
  role,
});

const READ: ActionRequest = { action: 'project.read' };
const CARDS: ActionRequest = { action: 'cards.write' };
const CONFIG: ActionRequest = { action: 'configuration.write' };
const CREATE: ActionRequest = { action: 'projects.create' };

describe('allowAll', () => {
  it('lets every role take every action, in a project and outside one', () => {
    for (const role of [...Object.values(MockRole), 'auditor' as MockRole]) {
      const user = userOf(role);
      expect([READ, CARDS, CONFIG].map(allowAll.project(user, 'p'))).toEqual([
        true,
        true,
        true,
      ]);
      expect(allowAll.directory(user)(CREATE)).toBe(true);
    }
  });
});

describe('mockRolePolicy', () => {
  const allowed = (role: MockRole) =>
    [READ, CARDS, CONFIG].map(mockRolePolicy.project(userOf(role), 'p'));

  it.each([
    [MockRole.Reader, [true, false, false]],
    [MockRole.Editor, [true, true, false]],
    [MockRole.Admin, [true, true, true]],
    [MockRole.Connector, [false, false, false]],
  ])('gives a %s their role in a project', (role, expected) => {
    expect(allowed(role)).toEqual(expected);
  });

  it('lets editors and admins create projects', () => {
    for (const role of Object.values(MockRole)) {
      expect(mockRolePolicy.directory(userOf(role))(CREATE)).toBe(
        role === MockRole.Admin || role === MockRole.Editor,
      );
    }
  });

  it('gives an unknown role nothing', () => {
    for (const role of ['auditor', '__proto__', 'constructor']) {
      expect(allowed(role as MockRole)).toEqual([false, false, false]);
    }
  });

  it('lets a connector change the configuration on its routes only', () => {
    const connector = mockRolePolicy.connectorRoutes!(
      userOf(MockRole.Connector),
      'p',
    );
    expect([READ, CARDS, CONFIG].map(connector)).toEqual([false, false, true]);
    // Anyone else has there what they have elsewhere.
    const reader = mockRolePolicy.connectorRoutes!(
      userOf(MockRole.Reader),
      'p',
    );
    expect([READ, CARDS, CONFIG].map(reader)).toEqual([true, false, false]);
  });
});
