// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it } from 'vitest';

import {
  frozenTime,
  frozenTimeZone,
  localTimeZone,
  now,
  runAt,
} from '../../../src/shared/utils/clock.js';

describe('clock', () => {
  const at = new Date('2026-01-02T03:04:05.678Z');
  const zone = 'Europe/Helsinki';

  it('gives the time now outside a frozen context', () => {
    const before = Date.now();
    const time = now().getTime();
    expect(time).toBeGreaterThanOrEqual(before);
    expect(time).toBeLessThanOrEqual(Date.now());
    expect(frozenTime()).toBeUndefined();
  });

  it('gives the frozen time for the whole of the work, also across awaits', async () => {
    const seen = await runAt(at, zone, async () => {
      const first = now();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [first, now(), frozenTime()];
    });
    expect(seen).toEqual([at, at, at]);
    expect(frozenTime()).toBeUndefined();
  });

  it('gives a copy, so a caller cannot change the frozen time', async () => {
    await runAt(at, zone, async () => {
      now().setFullYear(2000);
      frozenTime()!.setFullYear(2000);
      expect(now()).toEqual(at);
    });
  });

  it('keeps the time of the innermost frozen context', async () => {
    const inner = new Date('2027-05-06T07:08:09.000Z');
    const seen = await runAt(at, zone, async () => [
      await runAt(inner, zone, async () => now()),
      now(),
    ]);
    expect(seen).toEqual([inner, at]);
  });

  it('gives the time zone of the innermost frozen context', async () => {
    const seen = await runAt(at, zone, async () => [
      frozenTimeZone(),
      await runAt(at, 'Pacific/Kiritimati', async () => frozenTimeZone()),
    ]);
    expect(seen).toEqual([zone, 'Pacific/Kiritimati']);
    expect(frozenTimeZone()).toBeUndefined();
  });

  describe('local time zone', () => {
    const tz = process.env.TZ;
    afterEach(() => {
      if (tz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = tz;
      }
    });

    // For all but the first, Intl names no zone, or "Etc/Unknown", which it
    // then refuses.
    it.each(['Europe/Helsinki', '', 'UTC0', 'EST5', 'Nowhere/Atlantis'])(
      'gives a zone of the local dates when TZ is %j',
      (value) => {
        process.env.TZ = value;
        const timeZone = localTimeZone();
        expect(timeZone).toEqual(expect.any(String));
        const date = new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
        const local = [at.getFullYear(), at.getMonth() + 1, at.getDate()]
          .map((n) => String(n).padStart(2, '0'))
          .join('-');
        expect(date).toBe(local);
      },
    );
  });
});
