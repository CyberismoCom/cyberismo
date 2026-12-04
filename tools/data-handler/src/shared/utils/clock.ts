// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';

// Epoch milliseconds the clock is frozen at in this async context, and the
// IANA time zone that dates of that time are in.
const frozen = new AsyncLocalStorage<{ at: number; timeZone: string }>();

/** The IANA time zone of this process. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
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
 * @param timeZone IANA time zone of the dates of `at`; the process's when
 *   left out.
 * @param fn Work to run.
 */
export function runAt<T>(at: Date, fn: () => Promise<T>): Promise<T>;
export function runAt<T>(
  at: Date,
  timeZone: string,
  fn: () => Promise<T>,
): Promise<T>;
export function runAt<T>(
  at: Date,
  timeZoneOrFn: string | (() => Promise<T>),
  maybeFn?: () => Promise<T>,
): Promise<T> {
  const [timeZone, fn] =
    typeof timeZoneOrFn === 'function'
      ? [localTimeZone(), timeZoneOrFn]
      : [timeZoneOrFn, maybeFn!];
  return frozen.run({ at: at.getTime(), timeZone }, fn);
}
