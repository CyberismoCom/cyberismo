// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import type { ProjectAction } from '@cyberismo/model';
import { useCan } from './useCan';

interface GateProps {
  action: ProjectAction;
  fallback?: ReactNode;
  children: ReactNode;
}

/** Shows its children when the user may take `action` in the project being viewed. */
export function Gate({ action, fallback = null, children }: GateProps) {
  return useCan(action) ? <>{children}</> : <>{fallback}</>;
}
