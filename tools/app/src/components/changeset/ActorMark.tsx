// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Avatar } from '@mui/joy';
import SmartToyOutlinedIcon from '@mui/icons-material/SmartToyOutlined';
import { useTranslation } from 'react-i18next';
import type { ActorRef } from '@cyberismo/model';
import { getInitials } from '@/lib/utils';

// The sizes of a mark: in a list row, and in the history of a card.
const SIZES = { sm: { mark: 18, icon: 12 }, md: { mark: 24, icon: 16 } };

/**
 * Who made a change: a person's initials, or for an agent the agent mark,
 * a robot on the soft primary fill, where a person has initials.
 */
export function ActorMark({
  actor,
  size = 'md',
}: {
  actor: ActorRef;
  size?: keyof typeof SIZES;
}) {
  const { t } = useTranslation();
  const { mark, icon } = SIZES[size];
  if (actor.agent) {
    return (
      <Avatar
        sx={{
          '--Avatar-size': `${mark}px`,
          bgcolor: 'primary.softBg',
          color: 'primary.softColor',
          flexShrink: 0,
        }}
      >
        <SmartToyOutlinedIcon
          role="img"
          aria-label={t('changeset.reviewPage.agent')}
          aria-hidden={false}
          sx={{ fontSize: icon }}
        />
      </Avatar>
    );
  }
  return (
    <Avatar
      sx={{
        '--Avatar-size': `${mark}px`,
        bgcolor: 'background.level2',
        color: 'text.secondary',
        fontWeight: 'lg',
        // The initials are 10px in both sizes, as small as text gets here.
        fontSize: `calc(var(--Avatar-size) * ${10 / mark})`,
        flexShrink: 0,
      }}
    >
      {getInitials(actor.name)}
    </Avatar>
  );
}
