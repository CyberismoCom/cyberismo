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

// Whether the changeset being viewed is read-only now: an update from the
// project runs in it, and the backend refuses its writes as busy until the
// update ends.
function useChangeSetUpdating(): boolean {
  const { changeSetId } = useParams();
  const { data } = useChangeSet(changeSetId);
  return data?.updating === true;
}

/**
 * Whether the user has at least `minRole` here. In a read-only project
 * everyone but an administrator is a reader, and so is everyone in a
 * changeset that updates now.
 * @param options.ignoreUpdating Leave out the update of the changeset: for
 *   what does not write to it, such as choosing the changeset that agents
 *   follow, starting another changeset, or a control that waits for the
 *   update itself.
 */
export function useHasMinRole(
  minRole: UserRole,
  options: { ignoreUpdating?: boolean } = {},
): boolean {
  const { user } = useUser();
  const readOnly = useCurrentProjectReadOnly();
  const updating = useChangeSetUpdating() && !options.ignoreUpdating;
  if (!user) return false;
  let role = parseRole(user.role);
  // Administrators keep editing: they are how a freeze gets lifted.
  if (readOnly && role !== UserRole.Admin) role = UserRole.Reader;
  // A changeset that updates refuses every write, also an administrator's.
  // A user without a known role gets no role from it.
  if (updating && role !== null) role = UserRole.Reader;
  return roleSatisfies(role, minRole);
}
