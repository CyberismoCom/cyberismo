// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useScopedPath } from '@/lib/hooks/changeset';

/**
 * A link to a page of the app, such as `/cards/KEY`, that stays in the
 * changeset it is in, also when it is opened in a new tab.
 */
export function ScopedLink({
  to,
  children,
}: {
  to: string;
  children: ReactNode;
}) {
  const scoped = useScopedPath();
  return <Link to={scoped(to)}>{children}</Link>;
}

export default ScopedLink;
