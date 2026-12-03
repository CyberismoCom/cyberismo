// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Smooth scrolling, unless the user asks for reduced motion. While a smooth
 * scroll runs, an element under the pointer moves between mousedown and
 * mouseup, and the click is lost.
 */
export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
}
