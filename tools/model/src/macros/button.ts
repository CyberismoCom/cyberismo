// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The looks of a macro button. A solid button is the main action of a page;
 * the other buttons are outlined, soft, or plain. The macro schemas list the
 * same values.
 */
export const BUTTON_VARIANTS = ['solid', 'outlined', 'soft', 'plain'] as const;

export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];

/** The look of a button without the option `variant`. */
export const DEFAULT_BUTTON_VARIANT: ButtonVariant = 'solid';
