// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Link as JoyLink } from '@mui/joy';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { AgentWrite } from '@/lib/api/agent-activity';
import { useChangeList } from '@/lib/api/changesets';
import { formatTime, reviewItemId } from '@/lib/changeReview';
import { useScope } from '@/lib/hooks/changeset';
import { ReviewAlert } from '@/components/changeset/ReviewAlert';

/**
 * Tells that an agent changed the open card, and in a changeset, what its
 * last change to the card does, with a link to the change in the review.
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
  const { actor } = write;
  const names = {
    agent: actor.agent.name,
    person: actor.name,
    time: formatTime(write.at, i18n.language),
  };
  // What the agent did, once the list has its change: the latest change to
  // the card, if the agent made it.
  const ops = changes?.cards.find((change) => change.key === cardKey)?.ops;
  const last = ops?.[ops.length - 1];
  const summary =
    last?.actor.id === actor.id && last.actor.agent?.name === actor.agent.name
      ? last.summary
      : undefined;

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
    </ReviewAlert>
  );
}

export default AgentChangeAlert;
