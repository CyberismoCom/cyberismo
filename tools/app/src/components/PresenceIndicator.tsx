// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Fragment, type ReactNode } from 'react';
import { Chip, Stack, Tooltip, Typography } from '@mui/joy';
import EditIcon from '@mui/icons-material/Edit';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { useTranslation } from 'react-i18next';
import type { PresenceEntry } from '@/lib/api/presence';
import type { AgentWrite } from '@/lib/api/agent-activity';
import { useActorName } from '@/lib/hooks/changeset';
import { getInitials } from '@/lib/utils';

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
   * the agent icon and the name of the agent where a person has initials,
   * also the user's own.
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

  const label = (text: string) => (
    <Typography level="body-xs" component="span" sx={{ fontWeight: 'lg' }}>
      {text}
    </Typography>
  );
  const occupants = (mode: PresenceEntry['mode']): Occupant[] => [
    ...others
      .filter((e) => e.mode === mode)
      .map((e) => ({
        key: e.userId,
        name: e.userName,
        mark: label(getInitials(e.userName)),
      })),
    ...(mode === 'editing'
      ? agents.map((agent) => ({
          key: agent.key,
          name: actorName(agent.actor),
          mark: (
            <>
              <SmartToyOutlinedIcon
                role="img"
                aria-label={t('changeset.agent.mark')}
                aria-hidden={false}
                sx={{ fontSize: 14 }}
              />
              {label(agent.actor.agent.name)}
            </>
          ),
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
            <Chip
              size="sm"
              variant="soft"
              color={color}
              endDecorator={icon}
              sx={(theme) => ({
                '--Chip-minHeight': '24px',
                '--Chip-paddingInline': theme.spacing(1),
                gap: 0.75,
              })}
            >
              <Stack direction="row" gap={0.75} alignItems="center">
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
