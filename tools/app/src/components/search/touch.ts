// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Search's rules for touch screens and small viewports.

import { useEffect, useState } from 'react';
import { useMediaQuery } from '@mui/material';

/** A touch screen: no keyboard hints, and targets big enough to tap. */
export const COARSE = '@media (pointer: coarse)';

/** Rows, chips and controls at least 44px tall on a touch screen. */
export const TAP = { [COARSE]: { minHeight: 44 } } as const;

/** List rows at least 44px tall on a touch screen. */
export const TAP_ROWS = { [COARSE]: { '--ListItem-minHeight': '44px' } };

/**
 * Inputs 44px tall on a touch screen, with text of at least 16px: iOS zooms
 * the page into a smaller input when it takes the focus.
 */
export const TOUCH_INPUT = {
  [COARSE]: { minHeight: 44, '& input': { fontSize: '16px' } },
};

/** The backdrop behind search's dialogs and sheets: dimmed, not blurred. */
export const BACKDROP = {
  sx: {
    backdropFilter: 'none',
    bgcolor: 'rgba(var(--joy-palette-neutral-darkChannel) / 0.45)',
  },
};

export const useCoarsePointer = () =>
  useMediaQuery('(pointer: coarse)', { noSsr: true });

/**
 * Whether the filters are one full-screen sheet instead of chips with
 * dropdowns: a touch screen under 900px wide, or any screen under 500px
 * high, where a dropdown has no room.
 */
export const useSheets = () =>
  useMediaQuery(
    '(pointer: coarse) and (max-width: 899.95px), (max-height: 499.95px)',
    { noSsr: true },
  );

/**
 * The part of the screen the on-screen keyboard leaves: its height, and how
 * far its bottom is above the bottom of the layout viewport.
 */
export function useVisualViewport() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const measure = () => ({
    height: vv?.height ?? window.innerHeight,
    bottom: vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0,
  });
  const [size, setSize] = useState(measure);
  useEffect(() => {
    if (!vv) return;
    const on = () => setSize(measure());
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    return () => {
      vv.removeEventListener('resize', on);
      vv.removeEventListener('scroll', on);
    };
    // measure reads only vv and window.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vv]);
  return size;
}
