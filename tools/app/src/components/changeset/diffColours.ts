// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The look of a diff, named in one place: added lines on the soft fill of
 * success, removed lines on the soft fill of danger, each with a sign of
 * its own so that colour is not the only cue. A changed item, such as an
 * attachment with new bytes, and an unchanged line have no fill.
 */
export const DIFF_COLOURS = {
  added: { bg: 'success.softBg', sign: 'success.plainColor', char: '+' },
  removed: { bg: 'danger.softBg', sign: 'danger.plainColor', char: '−' },
  changed: { bg: 'transparent', sign: 'text.tertiary', char: '~' },
  same: { bg: 'transparent', sign: 'text.tertiary', char: ' ' },
} as const;

export type DiffKind = keyof typeof DIFF_COLOURS;
