// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import type * as Swr from 'swr';

const mutate = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<void>>(async () => {}),
);
vi.mock('swr', async (orig) => ({
  ...(await orig<typeof Swr>()),
  mutate: (...args: unknown[]) => mutate(...args),
}));

import { refreshOnProjectUpdated } from '@/lib/api/changesets';

const base = '/api/projects/TST/changesets';

describe('after the project moved on', () => {
  it('reads again what a changeset says about the project as it is now', () => {
    void refreshOnProjectUpdated('TST');
    const matches = mutate.mock.calls[0][0] as (key: unknown) => boolean;
    // Behind or not, whether it can be merged, and which cards changed
    // state in the project.
    for (const key of [
      base,
      `${base}/cs000001`,
      `${base}/cs000001/merge-check`,
      `${base}/cs000001/changes`,
      `${base}/cs000001/changes/tst_1`,
    ]) {
      expect(matches(key), key).toBe(true);
    }
    // The changeset's own cards, and other projects, are as they were.
    for (const key of [
      `${base}/cs000001/cards/tst_1`,
      '/api/projects/OTHER/changesets/cs000001/changes',
    ]) {
      expect(matches(key), key).toBe(false);
    }
  });
});
