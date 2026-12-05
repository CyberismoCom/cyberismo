// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/joy';

// Shared 24×24 soft-primary circular pill, used for both the count badge and
// the icon leading slot so they line up and share a visual treatment when used
// side-by-side as the leading content of an AccordionSummary (or similar
// header row). MUI icons inherit `currentColor` for their SVG fill, so the
// `color` token below also paints any icon child.
const SLOT_SX = {
  width: 24,
  height: 24,
  borderRadius: '50%',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  boxSizing: 'border-box',
  bgcolor: 'primary.softBg',
  color: 'primary.softColor',
} as const;

/**
 * A 24×24 circular soft-primary badge displaying a count. Renders nothing when
 * `count` is 0 so callers do not need to guard the call. A count of three
 * digits or more does not fit the circle: the badge grows into a pill of the
 * same height.
 */
export const CountBadge = ({ count }: { count: number }) => {
  if (count <= 0) return null;
  const wide = count >= 100;
  return (
    <Typography
      level="body-xs"
      sx={{
        ...SLOT_SX,
        lineHeight: 1,
        margin: 0,
        padding: 0,
        ...(wide && {
          width: 'auto',
          minWidth: 24,
          px: 1,
          // Half the height, so that the ends are round.
          borderRadius: 'lg',
        }),
      }}
    >
      {count}
    </Typography>
  );
};

/**
 * A 24×24 circular soft-primary pill for non-badge leading content (e.g. an
 * icon) so it occupies the same footprint and matches the visual treatment of
 * `CountBadge`.
 */
export const LeadingSlot = ({ children }: { children: ReactNode }) => (
  <Box sx={SLOT_SX}>{children}</Box>
);
