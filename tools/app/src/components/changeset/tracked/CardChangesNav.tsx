// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { List, ListItem, ListItemButton, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { ChangeStop } from '@/lib/trackedChanges';
import { useGoToStop } from '@/lib/hooks/trackedChanges';
import type { TrackedCard } from './trackedCard';

type Group = { id: string; label: string; stops: ChangeStop[] };

/**
 * The changes of the card in its sidebar, by what they change: each field,
 * its links, its attachments and its content, with how many changes each
 * has. A click goes to the first of them.
 */
export function CardChangesNav({ tracked }: { tracked: TrackedCard }) {
  const { t } = useTranslation();
  const { fieldLabel } = tracked.labels;
  const go = useGoToStop();
  const groups: Group[] = [];
  for (const stop of tracked.stops) {
    if (stop.type !== 'card') continue;
    const { part } = stop;
    const [id, label] =
      part.kind === 'field'
        ? [`field/${part.name}`, fieldLabel(part.name)]
        : part.kind === 'link'
          ? ['links', t('linkedCards')]
          : part.kind === 'attachment'
            ? ['attachments', t('changeset.tracked.attachments.title')]
            : part.kind === 'content'
              ? ['content', t('changeset.tracked.content.title')]
              : part.kind === 'moved'
                ? ['moved', t('changeset.tracked.stop.moved')]
                : ['card', t(`changeset.tracked.stop.card.${stop.card.kind}`)];
    const group = groups.find((each) => each.id === id);
    if (group) group.stops.push(stop);
    else groups.push({ id, label, stops: [stop] });
  }
  if (groups.length === 0) return null;
  return (
    <nav aria-labelledby="cardChangesHeading" data-cy="cardChangesNav">
      <Typography
        id="cardChangesHeading"
        level="title-sm"
        component="h2"
        sx={{ mb: 1 }}
      >
        {t('changeset.tracked.onThisCard')}
      </Typography>
      <List size="sm" sx={{ '--ListItem-radius': '6px', mb: 3, gap: 0.5 }}>
        {groups.map((group) => {
          const current = group.stops.some(
            (stop) => stop.id === tracked.current,
          );
          return (
            <ListItem key={group.id}>
              <ListItemButton
                selected={current}
                onClick={() => go(group.stops[0])}
                sx={{
                  justifyContent: 'space-between',
                  // The soft fill of primary reads in both themes.
                  ...(current && {
                    '&.Mui-selected': {
                      bgcolor: 'primary.softBg',
                      color: 'primary.softColor',
                    },
                  }),
                }}
              >
                <Typography level="body-xs" fontWeight="md" textColor="inherit">
                  {group.label}
                </Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {group.stops.length}
                </Typography>
              </ListItemButton>
            </ListItem>
          );
        })}
      </List>
    </nav>
  );
}

export default CardChangesNav;
