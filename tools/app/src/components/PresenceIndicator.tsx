// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Fragment, type ReactNode } from 'react';
import { Chip, Stack, Tooltip, Typography } from '@mui/joy';
import EditIcon from '@mui/icons-material/Edit';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { useTranslation } from 'react-i18next';
import type { PresenceEntry } from '@/lib/api/presence';
import type { AgentWrite } from '@/lib/api/agent-activity';
import { useActorName } from '@/lib/hooks/changeset';
import { getInitials } from '@/lib/utils';
import { ActorMark } from './changeset/ActorMark';

const MAX_VISIBLE = 2;

const groups = [
  {
    mode: 'editing',
    color: 'warning',
    icon: <EditIcon sx={{ fontSize: 14 }} />,
  },
  {
    mode: 'viewing',
    color: 'neutral',
    icon: <VisibilityIcon sx={{ fontSize: 14 }} />,
  },
] as const;

// One who is on the card: their name and their mark in the chip.
interface Occupant {
  key: string;
  name: string;
  mark: ReactNode;
}

interface PresenceIndicatorProps {
  presence: PresenceEntry[];
  /**
   * The agents that wrote to the card lately. They show as editing, with
   * the agent mark where a person has initials, also the user's own.
   */
  agents?: AgentWrite[];
  currentUserId?: string;
}

export default function PresenceIndicator({
  presence,
  agents = [],
  currentUserId,
}: PresenceIndicatorProps) {
  const { t } = useTranslation();
  const actorName = useActorName();

  const others = currentUserId
    ? presence.filter((e) => e.userId !== currentUserId)
    : presence;

  if (others.length === 0 && agents.length === 0) return null;

  const initials = (name: string) => (
    <Typography level="body-xs" component="span" sx={{ fontWeight: 'lg' }}>
      {getInitials(name)}
    </Typography>
  );
  const occupants = (mode: PresenceEntry['mode']): Occupant[] => [
    ...others
      .filter((e) => e.mode === mode)
      .map((e) => ({
        key: e.userId,
        name: e.userName,
        mark: initials(e.userName),
      })),
    ...(mode === 'editing'
      ? agents.map((agent) => ({
          key: agent.key,
          name: actorName(agent.actor),
          mark: <ActorMark actor={agent.actor} size="sm" />,
        }))
      : []),
  ];

  return (
    <Stack direction="row" gap={1} alignItems="center" sx={{ mx: 1 }}>
      {groups.map(({ mode, color, icon }) => {
        const users = occupants(mode);
        if (users.length === 0) return null;
        const visible = users.slice(0, MAX_VISIBLE);
        const hiddenCount = users.length - MAX_VISIBLE;
        const tooltip = t(`presence.${mode}`, {
          names: users.map((e) => e.name).join(', '),
        });

        return (
          <Tooltip
            key={mode}
            title={tooltip}
            placement="bottom"
            sx={{ whiteSpace: 'pre-line' }}
          >
            <Chip size="sm" variant="soft" color={color} endDecorator={icon}>
              <Stack direction="row" gap={0.5} alignItems="center">
                {visible.map((user) => (
                  <Fragment key={user.key}>{user.mark}</Fragment>
                ))}
                {hiddenCount > 0 && (
                  <Typography
                    level="body-xs"
                    component="span"
                    sx={{ fontWeight: 'lg' }}
                  >
                    +{hiddenCount}
                  </Typography>
                )}
              </Stack>
            </Chip>
          </Tooltip>
        );
      })}
    </Stack>
  );
}
