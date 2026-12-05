// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The colours of a diff, named in one place: added lines on the soft fill
 * of success, removed lines on the soft fill of danger, each with a sign
 * of its own so that colour is not the only cue.
 */
export const DIFF_COLOURS = {
  added: { bg: 'success.softBg', sign: 'success.plainColor' },
  removed: { bg: 'danger.softBg', sign: 'danger.plainColor' },
  same: { bg: 'transparent', sign: 'text.tertiary' },
} as const;
