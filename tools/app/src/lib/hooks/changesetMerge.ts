// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ChangeList, ChangeSetInfo } from '@cyberismo/model';
import { useMergeCheck } from '../api/changesets';
import { UserRole, useHasMinRole } from '../auth';

/**
 * Whether an open changeset can merge now, as its merge check says, with
 * the first cause that a merge would meet. Only those who can merge read
 * the check; the actions stay while an update runs, and wait for it.
 */
export function useChangeSetMerge(
  projectPrefix: string | undefined,
  changeSet: ChangeSetInfo | undefined,
  changes: ChangeList | undefined,
) {
  const canAct = useHasMinRole(UserRole.Editor, { ignoreUpdating: true });
  const open = changeSet?.status === 'active';
  const {
    data: check,
    loadError: checkError,
    mutate: checkAgain,
  } = useMergeCheck(
    open && canAct ? changeSet.id : null,
    undefined,
    projectPrefix,
  );
  const cause = check?.refusals[0];
  return {
    canAct,
    check,
    checkError,
    checkAgain,
    cause,
    behind: !!changeSet?.behind || cause?.code === 'changeset-behind',
    // The merge check is of the changes that the page shows.
    canMerge:
      !!check?.canMerge &&
      !!changes &&
      check.head === changes.head &&
      !changeSet?.updating,
  };
}
