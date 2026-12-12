// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Context } from 'hono';
import { isConnectorRoute } from '../../src/auth/connector.js';

const request = (method: string, path: string) =>
  ({ req: { method, path } }) as unknown as Context;

describe('isConnectorRoute', () => {
  it.each([
    ['POST', '/api/projects/p/calculations', true],
    ['POST', '/api/projects/p/resources/p/calculations/c/operation', true],
    ['GET', '/api/projects/p/calculations', false],
    ['POST', '/api/projects/p/resources/p/cardTypes/c/operation', false],
    ['POST', '/api/projects/p/cards/calculations', false],
    ['DELETE', '/api/projects/p/resources/p/calculations/c', false],
  ])('%s %s: %s', (method, path, expected) => {
    expect(isConnectorRoute(request(method, path))).toBe(expected);
  });
});
