// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type * as Swr from 'swr';
import type { GeneralSettings } from '@/lib/api/types';

const mutate = vi.fn();

vi.mock('swr', async (orig) => ({
  ...(await orig<typeof Swr>()),
  mutate: (...args: unknown[]) => mutate(...args),
}));

import { updateProjectSettings } from '@/lib/api/projectSettings';

const project: GeneralSettings = {
  name: 'Test',
  cardKeyPrefix: 'new',
  description: '',
  category: '',
  modules: [],
  gitRemoteUrl: null,
};

const fetchMock = vi.fn();

describe('updateProjectSettings', () => {
  beforeEach(() => {
    mutate.mockClear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => project,
    } as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the project the backend reports', async () => {
    expect(
      await updateProjectSettings({ cardKeyPrefix: 'new' }, 'old'),
    ).toEqual(project);
  });

  it('refreshes the project list and not the old prefix after a rename', async () => {
    await updateProjectSettings({ cardKeyPrefix: 'new' }, 'old');

    // The old prefix no longer exists; fetching it would fail.
    expect(mutate).toHaveBeenCalledWith('/api/projects');
    expect(mutate).not.toHaveBeenCalledWith('/api/projects/old/project');
    expect(mutate).not.toHaveBeenCalledWith('/api/projects/old/resources/tree');
  });

  it('refreshes the project and its resource tree after other changes', async () => {
    await updateProjectSettings({ name: 'Renamed' }, 'old');

    expect(mutate).toHaveBeenCalledWith('/api/projects/old/project');
    expect(mutate).toHaveBeenCalledWith('/api/projects/old/resources/tree');
    expect(mutate).not.toHaveBeenCalledWith('/api/projects');
  });
});
