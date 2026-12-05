// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useParams } from 'react-router';
import { useAvailableProjects, useUser } from '@/lib/api';
import { useChangeSet } from '@/lib/api/changesets';
import { getConfig } from '@/lib/utils';
import { UserRole, parseRole, roleSatisfies } from './roles';

/**
 * Whether an operator has marked the project being viewed read-only.
 *
 * A tenant-wide setting arrives as a reader role instead, so it needs no
 * handling here.
 */
function useCurrentProjectReadOnly(): boolean {
  const { projectPrefix } = useParams();
  const { data } = useAvailableProjects();
  if (getConfig().staticMode || !projectPrefix) return false;
  return (
    data?.projects.find((project) => project.prefix === projectPrefix)
      ?.readOnly === true
  );
}

/**
 * Whether the changeset being viewed is read-only now: an update from the
 * project runs in it, and the backend refuses its writes as busy until the
 * update ends.
 */
export function useChangeSetUpdating(): boolean {
  const { changeSetId } = useParams();
  const { data } = useChangeSet(changeSetId);
  return data?.updating === true;
}

export function useHasMinRole(minRole: UserRole): boolean {
  const { user } = useUser();
  const readOnly = useCurrentProjectReadOnly();
  const updating = useChangeSetUpdating();
  if (!user) return false;
  const role = parseRole(user.role);
  // Administrators keep editing: they are how a freeze gets lifted. A
  // changeset that updates refuses every write, also an administrator's.
  const capped = updating || (readOnly && role !== UserRole.Admin);
  const effective =
    capped && role !== null ? Math.min(role, UserRole.Reader) : role;
  return roleSatisfies(effective, minRole);
}
