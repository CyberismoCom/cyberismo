// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box } from '@mui/joy';
import type SvgIcon from '@mui/material/SvgIcon';

/**
 * An icon in a colour of the Joy palette, such as a review mark. The icons
 * are Material components, which read colours from the Material theme, so
 * the colour is set on a Joy element around the icon and the icon takes it.
 * With a label the icon is an image that screen readers name; without one
 * it is hidden from them.
 */
export function StatusIcon({
  icon: Icon,
  color,
  size = 16,
  label,
}: {
  icon: typeof SvgIcon;
  /** A Joy palette token, such as `success.plainColor`. */
  color: string;
  size?: number;
  label?: string;
}) {
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexShrink: 0, color }}>
      <Icon
        {...(label
          ? { role: 'img', 'aria-hidden': false, 'aria-label': label }
          : {})}
        sx={{ fontSize: size }}
      />
    </Box>
  );
}

export default StatusIcon;
