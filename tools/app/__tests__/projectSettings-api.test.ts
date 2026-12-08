// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SwrModule from '@/lib/swr';
import type * as SwrLib from 'swr';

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

import {
  renameProjectPrefix,
  updateProjectSettings,
} from '@/lib/api/projectSettings';

const base = '/api/workspaces/TST';

beforeEach(() => {
  callApi.mockClear();
  mutate.mockReset();
});

describe('project settings writes', () => {
  it('updateProjectSettings sends one request and revalidates the settings, not the project list', async () => {
    await updateProjectSettings({ name: 'Renamed' }, 'TST');

    expect(callApi.mock.calls).toEqual([
      [`${base}/project`, 'PATCH', { name: 'Renamed' }],
    ]);
    expect(mutate.mock.calls.map(([key]) => key).sort()).toEqual(
      [`${base}/project`, `${base}/resources/tree`].sort(),
    );
  });

  it('renameProjectPrefix sends one request and returns the new prefix', async () => {
    callApi.mockResolvedValueOnce({ cardKeyPrefix: 'new' });

    expect(await renameProjectPrefix('new', 'TST')).toBe('new');

    expect(callApi.mock.calls).toEqual([
      [`${base}/project/prefix`, 'PUT', { cardKeyPrefix: 'new' }],
    ]);
  });

  // The old prefix no longer exists; fetching it would fail. The caller moves
  // to the new prefix, which the project list must know by then.
  it('renameProjectPrefix refreshes the project list and not the old prefix', async () => {
    callApi.mockResolvedValueOnce({ cardKeyPrefix: 'new' });
    let listed!: () => void;
    mutate.mockImplementation(
      () => new Promise<void>((resolve) => (listed = resolve)),
    );
    const pending = Symbol('pending');

    const rename = renameProjectPrefix('new', 'TST');

    await vi.waitFor(() => expect(listed).toBeDefined());
    expect(mutate.mock.calls.map(([key]) => key)).toEqual(['/api/workspaces']);
    expect(await Promise.race([rename, Promise.resolve(pending)])).toBe(
      pending,
    );
    listed();
    await expect(rename).resolves.toBe('new');
  });
});
