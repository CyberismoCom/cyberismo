// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/joy';
import AddIcon from '@mui/icons-material/Add';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import { useTranslation } from 'react-i18next';
import type { CardChange } from '@cyberismo/model';
import { Del, Ins } from './Tracked';
import { DIFF_COLOURS } from '../diffColours';
import { StatusIcon } from '../StatusIcon';
import {
  TreeMarksContext,
  useTreeMarkOf,
  type TreeMarks,
} from './treeMarksContext';

/** Gives the tree nodes inside it the marks of the changes. */
export function TreeMarksProvider({
  marks,
  children,
}: {
  marks: TreeMarks | null;
  children: ReactNode;
}) {
  return (
    <TreeMarksContext.Provider value={marks}>
      {children}
    </TreeMarksContext.Provider>
  );
}

// The icons are Material components, which read colours from the Material
// theme: the Joy colour is set around them, and they take it.
const KIND_ICONS = {
  created: { icon: AddIcon, color: DIFF_COLOURS.added.sign },
  modified: { icon: EditOutlinedIcon, color: 'text.secondary' },
  moved: { icon: EditOutlinedIcon, color: 'text.secondary' },
  deleted: { icon: RemoveIcon, color: DIFF_COLOURS.removed.sign },
} as const;

function KindIcon({ kind }: { kind: CardChange['kind'] }) {
  const { t } = useTranslation();
  const { icon, color } = KIND_ICONS[kind];
  return (
    <Box component="span" sx={{ display: 'inline-flex', ml: 0.5 }}>
      <StatusIcon
        icon={icon}
        color={color}
        label={t(`changeset.tracked.tree.${kind}`)}
      />
    </Box>
  );
}

function BranchCount({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <Box
      component="span"
      aria-label={t('changeset.tracked.tree.below', { count })}
      sx={{
        minWidth: 20,
        height: 20,
        px: 0.5,
        boxSizing: 'border-box',
        borderRadius: 10,
        bgcolor: 'primary.softBg',
        color: 'primary.softColor',
        typography: 'body-xs',
        fontWeight: 'md',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        ml: 0.5,
      }}
    >
      {count}
    </Box>
  );
}

/**
 * The title of a card in the tree: added for a new card, deleted for a
 * deleted one, while changes are highlighted.
 */
export function TreeNodeTitle({
  cardKey,
  children,
}: {
  cardKey: string;
  children: ReactNode;
}) {
  const { kind } = useTreeMarkOf(cardKey);
  return kind === 'created' ? (
    <Ins>{children}</Ins>
  ) : kind === 'deleted' ? (
    <Del>{children}</Del>
  ) : (
    children
  );
}

/**
 * The marks after the title of a card in the tree: the icon of its change
 * and the count of changed cards below it.
 */
export function TreeNodeMarks({ cardKey }: { cardKey: string }) {
  const { kind, count } = useTreeMarkOf(cardKey);
  return (
    <>
      {kind && <KindIcon kind={kind} />}
      {count !== undefined && <BranchCount count={count} />}
    </>
  );
}

/** What the marks of the tree mean, under the tree. */
export function TreeLegend() {
  const { t } = useTranslation();
  const row = (icon: ReactNode, text: ReactNode) => (
    <Stack direction="row" alignItems="center" gap={0.75}>
      {icon}
      <span>{text}</span>
    </Stack>
  );
  return (
    <Typography
      component="div"
      level="body-xs"
      textColor="text.secondary"
      data-cy="treeLegend"
      sx={{
        mx: 2,
        mb: 2,
        pt: 1.5,
        borderTop: '1px solid',
        borderColor: 'divider',
        display: 'flex',
        flexDirection: 'column',
        gap: 0.5,
      }}
    >
      {row(
        <KindIcon kind="created" />,
        <Ins>{t('changeset.tracked.tree.created')}</Ins>,
      )}
      {row(<KindIcon kind="modified" />, t('changeset.tracked.tree.modified'))}
      {row(
        <KindIcon kind="deleted" />,
        <Del>{t('changeset.tracked.tree.deleted')}</Del>,
      )}
      {row(
        <Box component="span" sx={{ ml: -0.5 }}>
          <BranchCount count={4} />
        </Box>,
        t('changeset.tracked.tree.countLegend'),
      )}
    </Typography>
  );
}
