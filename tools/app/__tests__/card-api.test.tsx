// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { SWRConfig } from 'swr';
import type * as SwrModule from '@/lib/swr';
import type * as SwrLib from 'swr';
import type * as ActionsModule from '@/lib/api/actions';
import rootReducer from '@/lib/slices';

const callApi = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/swr', async (importOriginal) => {
  const actual = await importOriginal<typeof SwrModule>();
  return { ...actual, callApi: (...args: unknown[]) => callApi(...args) };
});

const mutate = vi.fn();
vi.mock('swr', async (importOriginal) => {
  const actual = await importOriginal<typeof SwrLib>();
  return { ...actual, mutate: (...args: unknown[]) => mutate(...args) };
});

vi.mock('@/lib/api/actions', async (importOriginal) => ({
  ...(await importOriginal<typeof ActionsModule>()),
  createLink: vi.fn().mockResolvedValue(undefined),
  addAttachments: vi.fn().mockResolvedValue(undefined),
}));

import {
  ActionLostError,
  createCard,
  deleteCard,
  editCardContent,
  editCardField,
  moveCard,
  runAction,
  transitionCard,
  useCardMutations,
} from '@/lib/api/card';
import { ApiCallError } from '@/lib/swr';
import { useAttachments } from '@/lib/api/attachments';

const base = '/api/workspaces/TST';
const card = `${base}/cards/TST_1`;
const content = `${card}/content`;
const source = `${card}/source`;
const tree = `${base}/tree`;
const resourceTree = `${base}/resources/tree`;

function hook<T>(
  use: () => T,
  store = configureStore({ reducer: rootReducer }),
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <SWRConfig value={{ fetcher: () => new Promise(() => {}) }}>
        {children}
      </SWRConfig>
    </Provider>
  );
  return renderHook(use, { wrapper }).result.current;
}

beforeEach(() => {
  callApi.mockClear();
  mutate.mockReset();
});

// Mounted card keys are matched by a function; the rest by name.
const mutated = () =>
  mutate.mock.calls.map(([key]) =>
    typeof key === 'function' ? 'mounted cards' : key,
  );
const matcher = () =>
  mutate.mock.calls.find(([key]) => typeof key === 'function')![0] as (
    key: unknown,
  ) => boolean;

describe('card mutations', () => {
  it.each([
    {
      action: 'editCardContent',
      run: () => editCardContent('TST_1', 'x', 'TST'),
      keys: ['mounted cards', tree, resourceTree],
    },
    {
      action: 'editCardField',
      run: () => editCardField('TST_1', 'title', 'x', 'TST'),
      keys: ['mounted cards', tree, resourceTree],
    },
    {
      action: 'transitionCard',
      run: () => transitionCard('TST_1', 'Approve', 'TST'),
      keys: ['mounted cards', tree, resourceTree],
    },
    {
      action: 'moveCard',
      run: () => moveCard('TST_1', 'TST_2', 0, 'TST'),
      keys: ['mounted cards', tree, resourceTree],
    },
    {
      action: 'deleteCard',
      run: () => deleteCard('TST_1', 'TST'),
      keys: [card, content, source, 'mounted cards', tree, resourceTree],
    },
    {
      // The parent can show values calculated from its children.
      action: 'createCard',
      run: () => createCard('TST_1', 'test/templates/page', 'TST'),
      keys: ['mounted cards', tree],
    },
    {
      action: 'createLink',
      run: () =>
        hook(() => useCardMutations('TST_1', 'TST')).createLink(
          'TST_2',
          'relates',
        ),
      keys: ['mounted cards'],
    },
    {
      action: 'addAttachments',
      run: () =>
        hook(() => useAttachments('TST_1', undefined, 'TST')).addAttachments(
          [],
        ),
      keys: [source, content],
    },
  ])('$action revalidates its card entries', async ({ run, keys }) => {
    await run();

    expect(mutated().sort()).toEqual([...keys].sort());
  });

  it("refetches every mounted card's data, content and source", async () => {
    await editCardField('TST_1', 'title', 'x', 'TST');

    const mounted = matcher();
    expect(mounted(card)).toBe(true);
    expect(mounted(content)).toBe(true);
    expect(mounted(source)).toBe(true);
    expect(mounted(`${base}/cards/TST_2`)).toBe(true);
    expect(mounted(`${card}/action`)).toBe(false);
    expect(mounted(tree)).toBe(false);
    expect(mounted('/api/workspaces/OTHER/cards/TST_1')).toBe(false);
  });

  it.each([
    {
      action: 'editCardContent',
      run: () => editCardContent('TST_1', 'x', 'TST'),
      call: [`${card}/content`, 'PUT', { content: 'x' }],
    },
    {
      action: 'editCardField',
      run: () => editCardField('TST_1', 'labels', [], 'TST'),
      call: [`${card}/fields`, 'PATCH', { field: 'labels', value: [] }],
    },
    {
      action: 'transitionCard',
      run: () => transitionCard('TST_1', 'Approve', 'TST'),
      call: [`${card}/transition`, 'POST', { transition: 'Approve' }],
    },
    {
      action: 'moveCard',
      run: () => moveCard('TST_1', 'root', 2, 'TST'),
      call: [`${card}/move`, 'POST', { parent: 'root', index: 2 }],
    },
  ])('$action sends one request to its route', async ({ run, call }) => {
    await run();

    expect(callApi.mock.calls).toEqual([call]);
  });

  // Editors leave edit mode on resolve; the card must show the new values by
  // then, and a transitioned card its new transitions.
  it.each([
    {
      action: 'editCardContent',
      run: () => editCardContent('TST_1', 'x', 'TST'),
    },
    {
      action: 'editCardField',
      run: () => editCardField('TST_1', 'title', 'x', 'TST'),
    },
    {
      action: 'transitionCard',
      run: () => transitionCard('TST_1', 'Approve', 'TST'),
    },
    {
      action: 'moveCard',
      run: () => moveCard('TST_1', 'TST_2', 0, 'TST'),
    },
  ])('$action resolves only after the card is refetched', async ({ run }) => {
    let fetched!: () => void;
    mutate.mockImplementation((key: unknown) =>
      typeof key === 'function'
        ? new Promise<void>((resolve) => (fetched = resolve))
        : Promise.resolve(),
    );
    const pending = Symbol('pending');
    const write = run();

    await vi.waitFor(() => expect(fetched).toBeDefined());
    expect(await Promise.race([write, Promise.resolve(pending)])).toBe(pending);
    fetched();
    await expect(write).resolves.toBeUndefined();
  });
});

describe('runAction', () => {
  const action = `${card}/action`;

  it('posts the programs and refreshes the tree and the cards', async () => {
    callApi.mockResolvedValueOnce({ created: [] });

    expect(await runAction('TST_1', ['a.'], 'TST')).toEqual({ created: [] });
    expect(callApi).toHaveBeenCalledWith(action, 'POST', { programs: ['a.'] });
    expect(mutated()).toEqual([tree, 'mounted cards']);
    // The source too: the card editor shows it.
    const [mounted] = mutate.mock.calls[1];
    expect(mounted(card)).toBe(true);
    expect(mounted(source)).toBe(true);
  });

  it('marks the cards it created as recently created, from the hook', async () => {
    const store = configureStore({ reducer: rootReducer });
    callApi.mockResolvedValueOnce({
      created: [{ key: 'TST_2', title: 'New' }],
    });

    await hook(() => useCardMutations('TST_1', 'TST'), store).runAction(['a.']);

    expect(store.getState().card.recentlyCreated).toEqual(['TST_2']);
  });

  it('refreshes after an error answer and passes it on', async () => {
    const error = new ApiCallError(new Response(null, { status: 400 }), 'no');
    callApi.mockRejectedValueOnce(error);

    await expect(runAction('TST_1', ['a.'], 'TST')).rejects.toBe(error);
    expect(mutated()).toEqual([tree, 'mounted cards']);
  });

  it.each([
    [true, [tree, 'mounted cards']],
    [false, []],
  ])(
    'says the answer was lost, refreshing only a reachable server: %s',
    async (reachable, refreshed) => {
      callApi.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      if (reachable) callApi.mockResolvedValueOnce({});
      else callApi.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      const error = await runAction('TST_1', ['a.'], 'TST').catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(ActionLostError);
      expect((error as ActionLostError).refreshed).toBe(reachable);
      expect(callApi).toHaveBeenLastCalledWith(card, 'GET');
      expect(mutated()).toEqual(refreshed);
    },
  );
});
