// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box, Stack, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { CardLayout } from '@/components/card/CardLayout';
import LoadingGate from '@/components/LoadingGate';
import { useProjectCardView } from '@/lib/api/card';
import { useTree } from '@/lib/api/tree';
import { CardChangeBanner } from './CardChangeBanner';
import type { TrackedCard } from './trackedCard';

/**
 * A card that the changeset deletes, while changes are highlighted: the
 * card as the project has it until the merge, read-only, with the banner
 * that restores it.
 */
export function DeletedCardView({ tracked }: { tracked: TrackedCard }) {
  const { t } = useTranslation();
  const { card, loadError } = useProjectCardView(tracked.change.key);
  const { tree } = useTree();
  if (loadError) {
    return (
      <Typography level="title-md" sx={{ p: 3 }}>
        {loadError instanceof Error ? loadError.message : t('unknownError')}
      </Typography>
    );
  }
  return (
    <Stack height="100%" data-cy="deletedCardView">
      <Box flexGrow={1} minHeight={0}>
        <LoadingGate values={[card, tree]}>
          <CardLayout
            cards={tree!}
            card={card!}
            linkTypes={[]}
            preview
            linkFormState="hidden"
            notice={<CardChangeBanner tracked={tracked} />}
            tracked={tracked}
          />
        </LoadingGate>
      </Box>
    </Stack>
  );
}

export default DeletedCardView;
