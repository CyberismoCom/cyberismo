// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Typography } from '@mui/joy';

/**
 * A small label above a section, in capitals and spaced out a little, such
 * as the headings of the scope menu and of the change list.
 */
export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <Typography
      level="body-xs"
      textTransform="uppercase"
      fontWeight="md"
      textColor="text.tertiary"
      letterSpacing="0.02em"
      component="div"
    >
      {children}
    </Typography>
  );
}

export default Eyebrow;
