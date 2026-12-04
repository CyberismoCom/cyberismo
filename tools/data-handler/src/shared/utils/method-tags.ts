// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The tags of a decorated method, on the function that replaces it.
const TAGS = Symbol('methodTags');

type Tagged = { [TAGS]?: ReadonlySet<symbol> };

/**
 * Marks the function a method decorator puts in place of a method. The mark
 * keeps the marks of the function it wraps, so the outermost function of a
 * method shows every decorator the method has.
 * @param wrapper Function the decorator returns.
 * @param target Function the decorator wraps.
 * @param tag What the decorator does.
 */
export function tagMethod(
  wrapper: (...args: never[]) => unknown,
  target: (...args: never[]) => unknown,
  tag: symbol,
): void {
  (wrapper as Tagged)[TAGS] = new Set([...methodTags(target), tag]);
}

/**
 * The marks of a method: what its decorators do.
 * @param method The method, as the class prototype holds it.
 */
export function methodTags(method: unknown): ReadonlySet<symbol> {
  return (method as Tagged | undefined)?.[TAGS] ?? new Set();
}
