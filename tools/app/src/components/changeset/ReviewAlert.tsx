// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Alert } from '@mui/joy';

/**
 * An alert of the review page: a soft alert with its icon, a bold lead
 * sentence and the rest in normal weight, and at most one action at the
 * end.
 */
export function ReviewAlert({
  color,
  icon,
  title,
  children,
  action,
  cy,
}: {
  color: 'primary' | 'success' | 'warning' | 'danger' | 'neutral';
  icon: ReactNode;
  /** The lead sentence, in bold. */
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  cy?: string;
}) {
  return (
    <Alert
      role="status"
      variant="soft"
      color={color}
      startDecorator={icon}
      endDecorator={action}
      data-cy={cy}
      sx={{
        alignItems: 'flex-start',
        gap: 1.5,
        px: 2,
        // Joy sets the whole message in medium weight; only the lead is bold.
        fontWeight: 'normal',
        // Warning, success and danger text takes the colour of their plain
        // variant, not the darker soft text colour of Joy.
        ...((color === 'warning' ||
          color === 'success' ||
          color === 'danger') && {
          color: `${color}.plainColor`,
        }),
      }}
    >
      <div>
        {title && <b>{title}</b>} {children}
      </div>
    </Alert>
  );
}

export default ReviewAlert;
