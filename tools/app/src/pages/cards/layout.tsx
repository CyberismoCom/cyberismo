// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { SearchableTreeMenu } from '../../components/SearchableTreeMenu';
import TwoColumnLayout from '../../components/TwoColumnLayout';
import { Outlet, useOutletContext } from 'react-router';

import { Box, CircularProgress, Typography, Container } from '@mui/joy';
import { useProject } from '../../lib/api';
import {
  useAppRouter,
  useKeyboardShortcut,
  useOptionalKeyParam,
  useDocumentTitle,
} from '../../lib/hooks';
import { useTree, useVisibleTree } from '../../lib/api/tree';
import { visibleCardKey } from '../../lib/utils';
import { useCard } from '../../lib/api/card';
import { CardTreeMenu } from '@/components/CardTreeMenu';
import type { AppLayoutOutletContext } from '../layout';
import { useCan } from '@/lib/auth';

/**
 * Delay in milliseconds before hiding the loading overlay after a move operation.
 * This prevents UI flickering when the move completes quickly and SWR revalidates.
 */
export default function AppLayout() {
  // Last URL parameter after /cards base is the card key
  const key = useOptionalKeyParam();
  const { project, loadError: error, isLoading, moveCard } = useProject();
  const { tree, isLoading: isLoadingTree, error: treeError } = useVisibleTree();
  // Hidden cards are in the full tree, so it gives the visible ancestors.
  const { tree: fullTree } = useTree();
  const { card } = useCard(key);
  const canEdit = useCan('cards.write');
  const router = useAppRouter();
  const { drawerOpen, setDrawerOpen } =
    useOutletContext<AppLayoutOutletContext>();

  // Set document title based on current card and project
  const title =
    card?.title && project?.name
      ? `${card.title} - ${project.name}`
      : project?.name || 'Cyberismo App';
  useDocumentTitle(title);

  useKeyboardShortcut(
    {
      key: 'home',
    },
    () => {
      const key = tree?.[0]?.key;
      if (key) {
        router.push(`/cards/${key}`);
      }
    },
  );

  if (isLoading || isLoadingTree)
    return (
      <Box padding={2}>
        <CircularProgress size="md" color="primary" />
      </Box>
    );

  if (error || !project || !tree) {
    return (
      <Container>
        <Typography level="body-md" color="danger">
          Could not open project
        </Typography>
        <Typography level="body-md" color="danger">
          {treeError ? treeError.message : error.message}
        </Typography>
      </Container>
    );
  }
  return (
    <TwoColumnLayout
      collapseBelow="md"
      drawerOpen={drawerOpen}
      onDrawerClose={() => setDrawerOpen(false)}
      leftPanel={
        <SearchableTreeMenu
          titleRightSlot={<CardTreeMenu />}
          tree={tree}
          selectedCardKey={
            key && fullTree ? visibleCardKey(key, fullTree) : (key ?? null)
          }
          onClose={() => setDrawerOpen(false)}
          onMove={canEdit ? moveCard : undefined}
          onCardSelect={(node) => {
            if (node.data.key) {
              router.push(`/cards/${node.data.key}`);
              setDrawerOpen(false);
            }
          }}
        />
      }
      rightPanel={<Outlet />}
    />
  );
}
