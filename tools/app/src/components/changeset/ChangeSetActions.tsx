// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  ChangeList,
  ChangeSetInfo,
  PolicyCheckFailure,
} from '@cyberismo/model';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import { DiscardChangesetModal } from './DiscardChangesetModal';
import { MergeChangesetModal } from './MergeChangesetModal';

/** The confirmations of a merge and of a discard of an open changeset. */
export function MergeDiscardModals({
  confirming,
  onClose,
  projectPrefix,
  changeSet,
  changes,
  warnings,
  cardKey,
  titleOf: givenTitleOf,
}: {
  confirming: 'merge' | 'discard' | undefined;
  onClose: () => void;
  projectPrefix: string;
  changeSet: ChangeSetInfo;
  changes: ChangeList;
  warnings: PolicyCheckFailure[];
  /** The card that the page shows, which the project shows after a merge. */
  cardKey?: string;
  /** How the page names cards; by default, as the changeset does. */
  titleOf?: (key: string) => string;
}) {
  const labels = useChangeLabels(projectPrefix, changeSet.id);
  const titleOf = givenTitleOf ?? labels.titleOf;
  return (
    <>
      <MergeChangesetModal
        open={confirming === 'merge'}
        onClose={onClose}
        projectPrefix={projectPrefix}
        changeSet={changeSet}
        changes={changes}
        warnings={warnings}
        cardKey={cardKey}
        titleOf={titleOf}
      />
      <DiscardChangesetModal
        open={confirming === 'discard'}
        onClose={onClose}
        projectPrefix={projectPrefix}
        changeSet={changeSet}
        steps={changes.steps}
        cardKey={cardKey}
      />
    </>
  );
}
