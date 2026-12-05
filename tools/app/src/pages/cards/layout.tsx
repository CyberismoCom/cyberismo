// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { SearchableTreeMenu } from '../../components/SearchableTreeMenu';
import TwoColumnLayout from '../../components/TwoColumnLayout';
import { Outlet, useOutletContext } from 'react-router';

import { Box, CircularProgress, Container, Stack, Typography } from '@mui/joy';
import { useProject } from '../../lib/api';
import {
  useAppRouter,
  useKeyboardShortcut,
  useOptionalKeyParam,
  useDocumentTitle,
} from '../../lib/hooks';
import { findParentCard } from '../../lib/utils';
import { useVisibleTree } from '../../lib/api/tree';
import { useCard } from '../../lib/api/card';
import { CardTreeMenu } from '@/components/CardTreeMenu';
import type { AppLayoutOutletContext } from '../layout';
import {
  TreeLegend,
  TreeMarksProvider,
} from '@/components/changeset/tracked/TreeMarks';
import { useTrackedTree } from '@/components/changeset/tracked/useTrackedTree';
import { UserRole, useHasMinRole } from '@/lib/auth';

/**
 * Delay in milliseconds before hiding the loading overlay after a move operation.
 * This prevents UI flickering when the move completes quickly and SWR revalidates.
 */
export default function AppLayout() {
  // Last URL parameter after /cards base is the card key
  const key = useOptionalKeyParam();
  const { project, loadError: error, isLoading, updateCard } = useProject();
  const {
    tree: visibleTree,
    isLoading: isLoadingTree,
    error: treeError,
  } = useVisibleTree();
  // While changes are highlighted, the cards that the changeset deletes
  // stay in the tree, marked.
  const { tree, marks } = useTrackedTree(visibleTree ?? undefined);
  const { card } = useCard(key);
  const canEdit = useHasMinRole(UserRole.Editor);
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
        <TreeMarksProvider marks={marks}>
          <Stack height="100%" bgcolor="background.surface">
            <Box flexGrow={1} minHeight={0}>
              <SearchableTreeMenu
                titleRightSlot={<CardTreeMenu />}
                tree={tree}
                selectedCardKey={key ?? null}
                onClose={() => setDrawerOpen(false)}
                onMove={async (
                  cardKey: string,
                  newParent: string,
                  index: number,
                ) => {
                  if (!canEdit || marks?.kinds.get(cardKey) === 'deleted')
                    return;
                  const parent = findParentCard(tree, cardKey);
                  await updateCard(cardKey, {
                    parent: newParent === parent?.key ? undefined : newParent,
                    index,
                  });
                }}
                onCardSelect={(node) => {
                  if (node.data.key) {
                    router.push(`/cards/${node.data.key}`);
                    setDrawerOpen(false);
                  }
                }}
              />
            </Box>
            {marks && <TreeLegend />}
          </Stack>
        </TreeMarksProvider>
      }
      rightPanel={<Outlet />}
    />
  );
}
