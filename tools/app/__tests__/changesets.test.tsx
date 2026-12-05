// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import useSWR, { mutate } from 'swr';
import type { ChangeSetInfo } from '@cyberismo/model';
import {
  activateChangeSet,
  deactivateChangeSet,
  pathForScope,
  startChangeSet,
  useChangeList,
  useChangeSet,
  useChangeSets,
} from '@/lib/api/changesets';
import { callApi } from '@/lib/swr';
import { FakeEventSource, eventsWrapper, loadConfig } from './helpers/events';

vi.mock('@/lib/api/user', () => ({
  useUser: () => ({ user: { id: 'me', name: 'Me', role: 'editor' } }),
}));

const PROJECT = '/api/projects/TST';
const CHANGESET = `${PROJECT}/changesets/cs000001`;
const fetchMock = vi.fn();

const info = (overrides: Partial<ChangeSetInfo> = {}): ChangeSetInfo => ({
  id: 'cs000001',
  title: 'Explain changesets',
  owner: { kind: 'user', id: 'me', name: 'Me' },
  created: '2026-12-03T10:00:00.000Z',
  branch: 'cyberismo/changesets/cs000001',
  base: 'abc',
  status: 'active',
  active: true,
  behind: false,
  updating: false,
  reviewProgress: { reviewed: 0, cards: 1 },
  ...overrides,
});

beforeEach(async () => {
  FakeEventSource.instances = [];
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  await loadConfig(false, fetchMock);
  vi.stubGlobal('EventSource', FakeEventSource);
  window.history.replaceState(null, '', '/projects/TST/cards/TST_1');
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve));
  await mutate(() => true, undefined, { revalidate: false });
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

/** Renders `hook` with the events of the scope, counting each key read. */
function setup<T>(hook: () => T, changeSetId?: string, enabled = true) {
  const fetcher = vi.fn(async (key: string) =>
    key === CHANGESET ? info() : `${key} read`,
  );
  const { wrapper } = eventsWrapper(fetcher, {
    projectPrefix: 'TST',
    changeSetId,
    enabled,
  });
  const rendered = renderHook(hook, { wrapper });
  const reads = (key: string) =>
    fetcher.mock.calls.filter(([read]) => read === key).length;
  return { rendered, fetcher, reads };
}

const streamOf = (url: string) =>
  FakeEventSource.instances.find((source) => source.url === url)!;

describe('changeset events', () => {
  it('follows the changeset and the project in a changeset', async () => {
    window.history.replaceState(
      null,
      '',
      '/projects/TST/changesets/cs000001/cards/TST_1',
    );
    setup(() => null, 'cs000001');
    expect(
      FakeEventSource.instances.map((source) => source.url).sort(),
    ).toEqual([`${CHANGESET}/events`, `${PROJECT}/events`].sort());

    act(() =>
      streamOf(`${CHANGESET}/events`).emit('ready', { connectionId: 'c' }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `${CHANGESET}/events/presence`,
        expect.objectContaining({ method: 'PUT' }),
      ),
    );
  });

  it('follows one stream in the project', () => {
    setup(() => null);
    expect(FakeEventSource.instances.map((source) => source.url)).toEqual([
      `${PROJECT}/events`,
    ]);
  });

  it('puts the progress of an update into the cached changeset', async () => {
    const { rendered, reads } = setup(() => useChangeSet('cs000001').data);
    await waitFor(() => expect(rendered.result.current?.title).toBeDefined());

    act(() =>
      streamOf(`${PROJECT}/events`).emit('changeset.updated', {
        id: 'cs000001',
        action: 'updating',
        at: '2026-12-05T10:00:00.000Z',
        progress: { step: 2, steps: 5 },
      }),
    );
    await waitFor(() =>
      expect(rendered.result.current?.progress).toEqual({ step: 2, steps: 5 }),
    );
    expect(rendered.result.current?.updating).toBe(true);
    expect(reads(CHANGESET)).toBe(1);
  });

  it('reads the changeset again after an update, and what it holds', async () => {
    const { reads } = setup(() => {
      useChangeSet('cs000001');
      useChangeList('cs000001');
      useSWR(`${CHANGESET}/cards/TST_1`);
      useSWR(`${PROJECT}/cards/TST_1`);
    });
    await waitFor(() => expect(reads(`${PROJECT}/cards/TST_1`)).toBe(1));

    act(() =>
      streamOf(`${PROJECT}/events`).emit('changeset.updated', {
        id: 'cs000001',
        action: 'updated',
        at: '2026-12-05T10:00:00.000Z',
      }),
    );
    await waitFor(() => expect(reads(`${CHANGESET}/cards/TST_1`)).toBe(2));
    expect(reads(CHANGESET)).toBe(2);
    expect(reads(`${CHANGESET}/changes`)).toBe(2);
    expect(reads(`${PROJECT}/cards/TST_1`)).toBe(1);
  });

  it('reads the summary alone after a review mark', async () => {
    const { reads } = setup(() => {
      useChangeList('cs000001');
      useSWR(`${CHANGESET}/cards/TST_1`);
    });
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(1));

    act(() =>
      streamOf(`${PROJECT}/events`).emit('changeset.updated', {
        id: 'cs000001',
        action: 'reviewed',
        at: '2026-12-05T10:00:00.000Z',
      }),
    );
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(2));
    expect(reads(`${CHANGESET}/cards/TST_1`)).toBe(1);
  });

  it('reads the changesets again when the project moves on', async () => {
    const { reads } = setup(() => {
      useChangeSets();
      useChangeSet('cs000001');
      useChangeList('cs000001');
    });
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(1));

    act(() => streamOf(`${PROJECT}/events`).emit('project.updated', {}));
    await waitFor(() => expect(reads(`${PROJECT}/changesets`)).toBe(2));
    expect(reads(CHANGESET)).toBe(2);
    // Which of its cards changed state in the project is worked out against
    // the project as it is now.
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(2));
  });

  it('reads the review count again when an agent writes in the changeset', async () => {
    window.history.replaceState(
      null,
      '',
      '/projects/TST/changesets/cs000001/cards/TST_1',
    );
    const { reads } = setup(() => useChangeList('cs000001'), 'cs000001');
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(1));

    act(() =>
      streamOf(`${CHANGESET}/events`).emit('card.updated', {
        cardKey: 'TST_1',
      }),
    );
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(2));
  });

  it('reads the project again after a merge, and not the changeset', async () => {
    const { reads } = setup(() => {
      useSWR(`${CHANGESET}/cards/TST_1`);
      useSWR(`${PROJECT}/cards/TST_1`);
    });
    await waitFor(() => expect(reads(`${PROJECT}/cards/TST_1`)).toBe(1));

    act(() =>
      streamOf(`${PROJECT}/events`).emit('changeset.updated', {
        id: 'cs000001',
        action: 'merged',
        at: '2026-12-05T10:00:00.000Z',
      }),
    );
    await waitFor(() => expect(reads(`${PROJECT}/cards/TST_1`)).toBe(2));
    expect(reads(`${CHANGESET}/cards/TST_1`)).toBe(1);
  });

  it('opens the project stream again after it ends with an error', () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(
        null,
        '',
        '/projects/TST/changesets/cs000001/cards/TST_1',
      );
      setup(() => null, 'cs000001');
      const project = streamOf(`${PROJECT}/events`);
      project.readyState = FakeEventSource.CLOSED;
      act(() => project.emit('error'));
      expect(project.close).toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(3_000));
      expect(
        FakeEventSource.instances.filter(
          (source) => source.url === `${PROJECT}/events`,
        ),
      ).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens no stream for a changeset that is not known to be open', () => {
    setup(() => null, 'cs000001', false);
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});

describe('changeset API', () => {
  it('starts a changeset that the user works in', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(info()), { status: 201 }),
    );
    const started = await startChangeSet('Explain changesets', true, 'TST');
    expect(started.id).toBe('cs000001');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${PROJECT}/changesets`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      title: 'Explain changesets',
      activate: true,
    });
  });

  it('sets and clears the active changeset', async () => {
    await activateChangeSet('cs000001', 'TST');
    await deactivateChangeSet('TST');
    expect(
      fetchMock.mock.calls.map(([url, init]) => [url, init.method, init.body]),
    ).toEqual([
      [
        `${PROJECT}/changesets/active`,
        'PUT',
        JSON.stringify({ id: 'cs000001' }),
      ],
      [`${PROJECT}/changesets/active`, 'DELETE', undefined],
    ]);
  });

  it('reads the summary of a changeset again after a write in it', async () => {
    const { reads } = setup(() => {
      useChangeList('cs000001');
      useSWR(`${PROJECT}/cards/TST_1`);
    });
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(1));

    await act(() =>
      callApi(`${CHANGESET}/resources/base%2FcardTypes%2Fpage`, 'PUT', {}),
    );
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(2));
    expect(reads(`${PROJECT}/cards/TST_1`)).toBe(1);
  });

  // The stream tells the writes to cards, also the user's own; presence is
  // not a change.
  it('leaves card writes and presence to the event stream', async () => {
    const { reads } = setup(() => useChangeList('cs000001'));
    await waitFor(() => expect(reads(`${CHANGESET}/changes`)).toBe(1));

    await act(() =>
      callApi(`${CHANGESET}/cards/TST_1`, 'PATCH', { content: 'New' }),
    );
    await act(() => callApi(`${CHANGESET}/events/presence`, 'PUT', {}));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(reads(`${CHANGESET}/changes`)).toBe(1);
  });
});

describe('pathForScope', () => {
  const tree = (keys: string[]) =>
    new Response(
      JSON.stringify(keys.map((key) => ({ key, title: key, children: [] }))),
    );

  it('keeps the card when the target has it', async () => {
    fetchMock.mockResolvedValueOnce(tree(['TST_1']));
    await expect(
      pathForScope('/projects/TST/cards/TST_1', {
        projectPrefix: 'TST',
        changeSetId: 'cs000001',
      }),
    ).resolves.toBe('/projects/TST/changesets/cs000001/cards/TST_1');
    expect(fetchMock.mock.calls[0][0]).toBe(`${CHANGESET}/tree`);
  });

  it('goes to the cards when the target does not have the card', async () => {
    fetchMock.mockResolvedValueOnce(tree(['TST_2']));
    await expect(
      pathForScope('/projects/TST/changesets/cs000001/cards/TST_9', {
        projectPrefix: 'TST',
      }),
    ).resolves.toBe('/projects/TST/cards');
    expect(fetchMock.mock.calls[0][0]).toBe(`${PROJECT}/tree`);
  });

  it('keeps a page that is not a card without asking', async () => {
    await expect(
      pathForScope('/projects/TST/configuration/general', {
        projectPrefix: 'TST',
        changeSetId: 'cs000001',
      }),
    ).resolves.toBe('/projects/TST/changesets/cs000001/configuration/general');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
