// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';

// Epoch milliseconds the clock is frozen at in this async context.
const frozen = new AsyncLocalStorage<number>();

/**
 * The time to stamp into the project. Inside a write it is the write's own
 * time, the same for everything the write does, so a write made again with
 * the same time gives the same files. Elsewhere it is the time now.
 */
export function now(): Date {
  return new Date(frozen.getStore() ?? Date.now());
}

/** The time the clock is frozen at in this async context, if it is. */
export function frozenTime(): Date | undefined {
  const at = frozen.getStore();
  return at === undefined ? undefined : new Date(at);
}

/**
 * Runs `fn` with the clock frozen at `at`.
 * @param at Time that now() gives inside `fn`.
 * @param fn Work to run.
 */
export function runAt<T>(at: Date, fn: () => Promise<T>): Promise<T> {
  return frozen.run(at.getTime(), fn);
}
