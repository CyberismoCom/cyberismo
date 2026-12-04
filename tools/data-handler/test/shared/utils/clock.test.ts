// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  frozenTime,
  frozenTimeZone,
  localTimeZone,
  now,
  runAt,
} from '../../../src/shared/utils/clock.js';

describe('clock', () => {
  const at = new Date('2026-01-02T03:04:05.678Z');

  it('gives the time now outside a frozen context', () => {
    const before = Date.now();
    const time = now().getTime();
    expect(time).toBeGreaterThanOrEqual(before);
    expect(time).toBeLessThanOrEqual(Date.now());
    expect(frozenTime()).toBeUndefined();
  });

  it('gives the frozen time for the whole of the work, also across awaits', async () => {
    const seen = await runAt(at, async () => {
      const first = now();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [first, now(), frozenTime()];
    });
    expect(seen).toEqual([at, at, at]);
    expect(frozenTime()).toBeUndefined();
  });

  it('gives a copy, so a caller cannot change the frozen time', async () => {
    await runAt(at, async () => {
      now().setFullYear(2000);
      frozenTime()!.setFullYear(2000);
      expect(now()).toEqual(at);
    });
  });

  it('keeps the time of the innermost frozen context', async () => {
    const inner = new Date('2027-05-06T07:08:09.000Z');
    const seen = await runAt(at, async () => [
      await runAt(inner, async () => now()),
      now(),
    ]);
    expect(seen).toEqual([inner, at]);
  });

  it('gives the time zone of the frozen time, the process zone by default', async () => {
    const seen = await runAt(at, async () => [
      frozenTimeZone(),
      await runAt(at, 'Pacific/Kiritimati', async () => frozenTimeZone()),
    ]);
    expect(seen).toEqual([localTimeZone(), 'Pacific/Kiritimati']);
    expect(frozenTimeZone()).toBeUndefined();
  });
});
