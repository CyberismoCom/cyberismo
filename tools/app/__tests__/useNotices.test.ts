// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type * as Utils from '@/lib/utils';
import type { AppConfig } from '@/lib/definitions';

const swr = vi.fn();
vi.mock('swr', () => ({ default: (...args: unknown[]) => swr(...args) }));

const config = vi.fn<() => Partial<AppConfig>>();
vi.mock('@/lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof Utils>();
  return { ...actual, getConfig: () => config() };
});

import { useNotices } from '@/lib/api/notices';

// The key useNotices asks SWR for.
const keyWith = (given: Partial<AppConfig>, project?: string) => {
  config.mockReturnValue(given);
  renderHook(() => useNotices(project));
  return swr.mock.lastCall?.[0];
};

beforeEach(() => {
  swr.mockReset();
});

describe('useNotices', () => {
  it('asks for nothing while the server serves no notices', () => {
    expect(keyWith({ staticMode: false, features: { notices: false } })).toBe(
      null,
    );
    expect(keyWith({ staticMode: false })).toBe(null);
  });

  it('asks for nothing on a static site, even with notices on', () => {
    expect(
      keyWith({ staticMode: true, features: { notices: true } }, 'a'),
    ).toBe(null);
  });

  it("asks for the instance's notices, or with a project also its", () => {
    const on = { staticMode: false, features: { notices: true } };
    expect(keyWith(on)).toBe('/api/notices');
    expect(keyWith(on, 'a')).toBe('/api/workspaces/a/notices');
  });
});
