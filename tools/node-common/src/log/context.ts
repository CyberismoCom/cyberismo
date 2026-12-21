// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Logger } from 'pino';

type Bindings = Record<string, unknown>;

const context = new AsyncLocalStorage<Bindings>();

// The bindings of every record of the process, under any context.
let processBindings: Bindings = {};

/**
 * Adds `bindings` to every record the process logs from now on, replacing
 * those of an earlier call; a context's bindings win over them. For a host
 * that works on one project for its whole run, such as a CLI command.
 */
export function setLogContext(bindings: Bindings): void {
  processBindings = { ...bindings };
}

/**
 * Runs `fn` with `bindings` added to every record logged while it runs,
 * also from what it awaits and starts, and from loggers created before it.
 * Nested calls merge, the inner value winning; a key the logger or the log
 * call sets itself wins over the context's.
 * @returns what `fn` returns.
 */
export function withLogContext<T>(bindings: Bindings, fn: () => T): T {
  const outer = context.getStore();
  // A copy, which addLogBindings may change.
  return context.run({ ...outer, ...bindings }, fn);
}

/**
 * Adds `bindings` to the current context, for the rest of it: to what is
 * logged in it from now on, also by code that awaited before the call. For
 * a host that learns part of its context partway through, such as the
 * project of a request. Contexts opened inside it before the call do not
 * get them. Outside any context it does nothing.
 */
export function addLogBindings(bindings: Bindings): void {
  const store = context.getStore();
  if (store) Object.assign(store, bindings);
}

// The keys a logger binds; a logger's bindings do not change.
const boundKeys = new WeakMap<Logger, Set<string>>();

function keysOf(logger: Logger): Set<string> {
  let keys = boundKeys.get(logger);
  if (!keys) {
    keys = new Set(Object.keys(logger.bindings()));
    boundKeys.set(logger, keys);
  }
  return keys;
}

/**
 * pino's `mixin`: the context's bindings that `logger` does not bind
 * itself, so that no key is written twice. A new object each time, since
 * pino merges the call's fields into it.
 */
export function contextMixin(
  _fields: object,
  _level: number,
  logger: Logger,
): Bindings {
  const store = { ...processBindings, ...context.getStore() };
  const bound = keysOf(logger);
  const result: Bindings = {};
  for (const key in store) {
    if (!bound.has(key)) result[key] = store[key];
  }
  return result;
}
