// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';

// Epoch milliseconds the clock is frozen at in this async context, and the
// IANA time zone that dates of that time are in.
const frozen = new AsyncLocalStorage<{ at: number; timeZone: string }>();

/**
 * The time zone of this process: its IANA name or, when Intl does not know
 * it, its offset from UTC now, such as "+02:00". Intl does not know the zone
 * when TZ is empty or a POSIX rule, for example.
 */
export function localTimeZone(): string {
  // The type says string, but Intl gives undefined for a zone it cannot name.
  const name: string | undefined =
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (name !== undefined && knownTimeZone(name)) {
    return name;
  }
  const offset = -new Date().getTimezoneOffset();
  const hours = String(Math.trunc(Math.abs(offset) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
  return `${offset < 0 ? '-' : '+'}${hours}:${minutes}`;
}

// Whether Intl can give dates in a time zone; it cannot in "Etc/Unknown".
function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The time to stamp into the project. Inside a write it is the write's own
 * time, the same for everything the write does, so a write made again with
 * the same time gives the same files. Elsewhere it is the time now.
 */
export function now(): Date {
  return new Date(frozen.getStore()?.at ?? Date.now());
}

/** The time the clock is frozen at in this async context, if it is. */
export function frozenTime(): Date | undefined {
  const store = frozen.getStore();
  return store === undefined ? undefined : new Date(store.at);
}

/**
 * The time zone of the frozen time in this async context, if the clock is
 * frozen. A date of the frozen time, such as today's, is the date in it.
 */
export function frozenTimeZone(): string | undefined {
  return frozen.getStore()?.timeZone;
}

/**
 * Runs `fn` with the clock frozen at `at`.
 * @param at Time that now() gives inside `fn`.
 * @param timeZone Time zone of the dates of `at`.
 * @param fn Work to run.
 */
export function runAt<T>(
  at: Date,
  timeZone: string,
  fn: () => Promise<T>,
): Promise<T> {
  return frozen.run({ at: at.getTime(), timeZone }, fn);
}

// An offset from UTC as Intl or localTimeZone() write it: "GMT+14:00",
// "+02:00", "GMT" for UTC itself. Seconds, which old zones have, are left
// out.
const OFFSET = /^(?:GMT|(?:GMT)?([+-])(\d{2}):(\d{2})(?::\d{2})?)$/;

/**
 * The offset from UTC, in minutes east, that a time zone has at a time.
 * @param at The time.
 * @param timeZone An IANA time zone, or an offset as localTimeZone() gives
 *   one when Intl does not know the zone.
 * @throws if the time zone is neither.
 */
export function utcOffset(at: Date, timeZone: string): number {
  const name = OFFSET.test(timeZone)
    ? timeZone
    : new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'longOffset',
      })
        .formatToParts(at)
        .find((part) => part.type === 'timeZoneName')?.value;
  const match = OFFSET.exec(name ?? '');
  if (!match) {
    throw new Error(`Unknown time zone '${timeZone}'`);
  }
  const [, sign, hours, minutes] = match;
  if (sign === undefined) {
    return 0;
  }
  return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}
