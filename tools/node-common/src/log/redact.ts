// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import pino from 'pino';

/**
 * `text` with the userinfo of every URL in it removed. A module source or a
 * hub location can carry credentials, and git and fetch quote it in their
 * errors.
 */
export function redactUserinfo(text: string): string {
  return text.replace(/\/\/[^/\s]*@/g, '//');
}

// The prototype of what pino's err serializer returns.
const serializedErrorProto: unknown = Object.getPrototypeOf(
  pino.stdSerializers.err(new Error()),
);

// A copy of `value` with every string redacted. The serializer's result
// shares its fields' values with the error, which must not change.
function redactAll(value: unknown, copies: WeakMap<object, unknown>): unknown {
  if (typeof value === 'string') return redactUserinfo(value);
  if (typeof value !== 'object' || value === null) return value;
  const known = copies.get(value);
  if (known !== undefined) return known;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    copies.set(value, copy);
    for (const item of value) copy.push(redactAll(item, copies));
    return copy;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (
    proto !== Object.prototype &&
    proto !== null &&
    proto !== serializedErrorProto
  ) {
    return value;
  }
  const copy = Object.create(proto as object | null) as Record<string, unknown>;
  copies.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = redactAll(item, copies);
  }
  return copy;
}

/**
 * pino's err serializer, with the userinfo of URLs redacted from every
 * string of the result: the message, the stack, the causes they include,
 * and the error's own fields.
 */
export function serializeError(error: unknown): unknown {
  return redactAll(pino.stdSerializers.err(error as Error), new WeakMap());
}
