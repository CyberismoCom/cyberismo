// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import { Button, Link as JoyLink } from '@mui/joy';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import UndoIcon from '@mui/icons-material/Undo';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { AgentWrite } from '@/lib/api/agent-activity';
import { useChangeList } from '@/lib/api/changesets';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { actorKey, formatTime, reviewItemId } from '@/lib/changeReview';
import { useScope } from '@/lib/hooks/changeset';
import { useChangeLabels } from '@/lib/hooks/changeLabels';
import { ReviewAlert } from '@/components/changeset/ReviewAlert';
import { RevertCardModal } from '@/components/changeset/RevertCardModal';

/**
 * Tells that an agent changed the open card, and in a changeset, what its
 * last change to the card does, with a link to the change in the review
 * and a way to undo the changes to the card.
 */
export function AgentChangeAlert({
  cardKey,
  write,
}: {
  cardKey: string;
  write: AgentWrite;
}) {
  const { t, i18n } = useTranslation();
  const { changeSetId, basePath } = useScope();
  // The review counts of the app bar read the same list.
  const { data: changes } = useChangeList(changeSetId);
  const { titleOf } = useChangeLabels();
  const canEdit = useHasMinRole(UserRole.Editor);
  const [undoOpen, setUndoOpen] = useState(false);
  const { actor } = write;
  const names = {
    agent: actor.agent.name,
    person: actor.name,
    time: formatTime(write.at, i18n.language),
  };
  // What the agent did, once the list has its change: the latest change to
  // the card, if the agent made it.
  const change = changes?.cards.find((each) => each.key === cardKey);
  const ops = change?.ops;
  const last = ops?.[ops.length - 1];
  const summary =
    last && actorKey(last.actor) === write.key ? last.summary : undefined;

  // Undo takes the card back to how the project has it, as on the review
  // page; the project itself has no undo.
  const canUndo = !!changeSetId && !!change && canEdit;

  return (
    <ReviewAlert
      color="primary"
      icon={<SmartToyOutlinedIcon />}
      title={
        changeSetId
          ? t('changeset.agent.changedInChangeset', names)
          : t('changeset.agent.changed', names)
      }
      cy="agentChangeAlert"
      action={
        canUndo && (
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            startDecorator={<UndoIcon />}
            onClick={() => setUndoOpen(true)}
            data-cy="agentChangeUndo"
          >
            {t('changeset.agent.undo')}
          </Button>
        )
      }
    >
      {summary && t('changeset.agent.what', { summary })}{' '}
      {changeSetId && (
        <JoyLink
          component={Link}
          to={`${basePath}/review?change=${encodeURIComponent(reviewItemId.card(cardKey))}`}
          level="body-sm"
          data-cy="agentChangeShow"
        >
          {t('changeset.agent.showChanges')}
        </JoyLink>
      )}
      {canUndo && (
        <RevertCardModal
          open={undoOpen}
          onClose={() => setUndoOpen(false)}
          changeSetId={changeSetId}
          cardKey={cardKey}
          title={change.title || cardKey}
          titleOf={titleOf}
        />
      )}
    </ReviewAlert>
  );
}

export default AgentChangeAlert;
