// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Cache } from 'swr';
import type * as SwrLib from 'swr';

const mutate = vi.fn();
vi.mock('swr', async (importOriginal) => {
  const actual = await importOriginal<typeof SwrLib>();
  return { ...actual, mutate: (...args: unknown[]) => mutate(...args) };
});

import {
  ApiCallError,
  callApi,
  createApiCallError,
  fetcher,
  getSwrConfig,
  globalApiPaths,
  projectApiPaths,
} from '@/lib/swr';
import { store } from '@/lib/store';

describe('globalApiPaths', () => {
  it('returns /api/workspaces for projects()', () => {
    expect(globalApiPaths.projects()).toBe('/api/workspaces');
  });

  it('returns /api/auth/me for user()', () => {
    expect(globalApiPaths.user()).toBe('/api/auth/me');
  });
});

describe('projectApiPaths', () => {
  describe('with explicit prefix', () => {
    it('builds correct base path', () => {
      const paths = projectApiPaths('TST');
      expect(paths.cards()).toBe('/api/workspaces/TST/cards');
    });

    it('encodes special characters in prefix', () => {
      const paths = projectApiPaths('my project');
      expect(paths.cards()).toBe('/api/workspaces/my%20project/cards');
    });

    it('builds card path with key', () => {
      const paths = projectApiPaths('TST');
      expect(paths.card('TST_1')).toBe('/api/workspaces/TST/cards/TST_1');
    });

    it('keeps a card key inside the cards path', () => {
      const paths = projectApiPaths('TST');
      expect(paths.card('../../x')).toBe(
        '/api/workspaces/TST/cards/..%2F..%2Fx',
      );
      expect(paths.cardContent('a/b')).toBe(
        '/api/workspaces/TST/cards/a%2Fb/content',
      );
      expect(paths.cardSource('a/b')).toBe(
        '/api/workspaces/TST/cards/a%2Fb/source',
      );
    });

    it('builds attachment path with encoding', () => {
      const paths = projectApiPaths('TST');
      expect(paths.attachment('TST_1', 'my file.png')).toBe(
        '/api/workspaces/TST/cards/TST_1/a/my%20file.png',
      );
    });

    it('builds cardTypeFieldVisibility path with encoding', () => {
      const paths = projectApiPaths('TST');
      expect(paths.cardTypeFieldVisibility('my/type')).toBe(
        '/api/workspaces/TST/cardTypes/my%2Ftype/field-visibility',
      );
    });

    it('builds project event paths', () => {
      const paths = projectApiPaths('TST');
      expect(paths.events()).toBe('/api/workspaces/TST/events');
      expect(paths.presence()).toBe('/api/workspaces/TST/events/presence');
    });

    it('builds resource paths', () => {
      const paths = projectApiPaths('TST');
      expect(paths.resourceTree()).toBe('/api/workspaces/TST/resources/tree');
      expect(paths.resource('fieldTypes/myField')).toBe(
        '/api/workspaces/TST/resources/fieldTypes/myField',
      );
      expect(paths.resourceOperation('fieldTypes/myField')).toBe(
        '/api/workspaces/TST/resources/fieldTypes/myField/operation',
      );
    });

    it('builds project clean path', () => {
      const paths = projectApiPaths('TST');
      expect(paths.projectClean()).toBe('/api/workspaces/TST/project/clean');
    });

    it('builds project module paths', () => {
      const paths = projectApiPaths('TST');
      expect(paths.project()).toBe('/api/workspaces/TST/project');
      expect(paths.projectModulesAdd()).toBe(
        '/api/workspaces/TST/project/modules',
      );
      expect(paths.projectModulesUpdate()).toBe(
        '/api/workspaces/TST/project/modules/update',
      );
      expect(paths.projectModuleUpdate('my-mod')).toBe(
        '/api/workspaces/TST/project/modules/my-mod/update',
      );
      expect(paths.projectModuleDelete('my-mod')).toBe(
        '/api/workspaces/TST/project/modules/my-mod',
      );
      expect(paths.projectModulesImportable()).toBe(
        '/api/workspaces/TST/project/modules/importable',
      );
    });
  });

  describe('different prefixes produce different paths', () => {
    it('uses the prefix in all paths', () => {
      const pathsA = projectApiPaths('AAA');
      const pathsB = projectApiPaths('BBB');
      expect(pathsA.cards()).not.toBe(pathsB.cards());
      expect(pathsA.tree()).toBe('/api/workspaces/AAA/tree');
      expect(pathsB.tree()).toBe('/api/workspaces/BBB/tree');
    });
  });
});

describe('createApiCallError', () => {
  it('keeps the message and the details of a JSON error body', async () => {
    const error = await createApiCallError(
      new Response(JSON.stringify({ error: 'no', details: { program: 2 } }), {
        status: 503,
      }),
    );

    expect(error.message).toBe('no');
    expect(error.details).toEqual({ program: 2 });
  });
});

describe('refresh failure notice', () => {
  const { onError, onSuccess } = getSwrConfig();
  const cache = new Map([
    ['/loaded', { data: 'last' }],
    ['/other', { data: 'last' }],
  ]) as unknown as Cache;
  const config = { cache } as never;
  const fail = (key: string, error: unknown = new TypeError('down')) =>
    onError!(error, key, config);
  const succeed = (key = '/loaded') => onSuccess!(undefined, key, config);
  const notices = () => store.getState().notifications.notifications;

  beforeEach(() => succeed());

  it('shows one notice per outage and clears it once the backend answers', () => {
    fail('/loaded');
    fail('/other');
    fail('/loaded');
    expect(notices()).toHaveLength(1);

    succeed('/other');
    expect(notices()).toHaveLength(0);

    fail('/loaded');
    expect(notices()).toHaveLength(1);
  });

  it.each([
    ['a first load fails', '/never-loaded', new TypeError('down')],
    [
      'a loaded resource is gone',
      '/loaded',
      new ApiCallError(new Response(null, { status: 404 })),
    ],
  ])('shows nothing when %s, since the view shows it', (_, key, error) => {
    fail(key, error);
    expect(notices()).toHaveLength(0);
  });
});

describe('a refused request', () => {
  const answer = (
    status: number,
    code: string,
    details: Record<string, unknown> = { action: 'cards.write' },
  ) =>
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ error: 'refused', code, details }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

  beforeEach(() => mutate.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it('reloads the project list on a refusal by the policy, so the app stops offering what is refused', async () => {
    answer(403, 'permission-denied');
    await expect(
      callApi('/api/projects/p/cards/p_1/content', 'PUT', { content: '' }),
    ).rejects.toBeInstanceOf(ApiCallError);
    expect(mutate).toHaveBeenCalledWith(globalApiPaths.projects());

    mutate.mockClear();
    await expect(fetcher('/api/projects/p/project/hubs')).rejects.toThrow(
      'refused',
    );
    expect(mutate).toHaveBeenCalledWith(globalApiPaths.projects());
  });

  it("reloads nothing when the project's own rules refuse, e.g. a transition", async () => {
    answer(403, 'permission-denied', { reasons: ['Not in this state'] });
    await expect(
      callApi('/api/projects/p/cards/p_1/transition', 'POST', {}),
    ).rejects.toBeInstanceOf(ApiCallError);
    expect(mutate).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'read-only'],
    [404, 'not-found'],
  ])('reloads nothing on a %i with code %s', async (status, code) => {
    answer(status, code);
    await expect(fetcher('/api/projects/p/cards/p_9')).rejects.toBeInstanceOf(
      ApiCallError,
    );
    expect(mutate).not.toHaveBeenCalled();
  });
});
