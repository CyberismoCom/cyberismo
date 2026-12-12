// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useMemo, useState } from 'react';
import {
  Modal,
  ModalDialog,
  Typography,
  DialogTitle,
  DialogContent,
  Divider,
  DialogActions,
  Button,
  Tabs,
  Tab,
  TabList,
  TabPanel,
  Input,
  Box,
  CircularProgress,
  Stack,
} from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useCard, useResourceTree } from '../../lib/api';
import { useAppSelector } from '../../lib/hooks';
import {
  deepCopy,
  filterCards,
  findParentCard,
  getMoveableCards,
} from '../../lib/utils';
import { formatDistanceToNow } from 'date-fns';
import { TreeMenu } from '../TreeMenu';
import { useDispatch } from 'react-redux';
import { addNotification } from '@/lib/slices/notifications';
import { useVisibleTree } from '@/lib/api/tree';
import {
  TEMPLATE_PREFIX,
  buildProjectDestinationsTree,
  buildTemplateMoveTree,
  isProjectRootKey,
  isTemplateCard,
  isTemplateContainerKey,
} from '@/lib/templateMoveTree';
import type { QueryResult } from '@cyberismo/model';

export interface MoveCardModalProps {
  open: boolean;
  onClose: () => void;
  cardKey: string;
}

enum TabEnum {
  RECENTS,
  ALL,
}

export function MoveCardModal({ open, onClose, cardKey }: MoveCardModalProps) {
  const { t } = useTranslation();

  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const { tree, isLoading: isLoadingTree } = useVisibleTree();
  const {
    resourceTree,
    isLoading: isLoadingResourceTree,
    loadError: resourceTreeError,
  } = useResourceTree();

  const { moveCard, isUpdating } = useCard(cardKey);
  const recents = useAppSelector((state) => state.recentlyViewed.pages);

  const dispatch = useDispatch();

  const [currentTab, setCurrentTab] = useState(TabEnum.RECENTS);

  // Template cards, module ones too, are the cards of the resource tree;
  // without it, where the card lives is unknown.
  const sourceIsTemplate =
    isLoadingResourceTree || resourceTreeError
      ? null
      : isTemplateCard(resourceTree ?? [], cardKey);

  const destinationsTree = useMemo(() => {
    if (sourceIsTemplate === null) return null;
    if (sourceIsTemplate) {
      return buildTemplateMoveTree(resourceTree);
    }
    const built = buildProjectDestinationsTree(tree);
    if (built[0]) {
      built[0].title = t('moveCardModal.projectTopLevel');
    }
    return built;
  }, [sourceIsTemplate, resourceTree, tree, t]);

  const move = useCallback(async () => {
    if (!selected) return;
    let target = selected;
    if (isProjectRootKey(selected)) {
      target = 'root';
    } else if (isTemplateContainerKey(selected)) {
      target = `root:${selected.slice(TEMPLATE_PREFIX.length)}`;
    }
    try {
      await moveCard(target);
      dispatch(
        addNotification({
          message: t('moveCardModal.success'),
          type: 'success',
        }),
      );
      onClose();
    } catch (error) {
      dispatch(
        addNotification({
          message: error instanceof Error ? error.message : '',
          type: 'error',
        }),
      );
    }
  }, [selected, moveCard, t, onClose, dispatch]);

  const isLoading =
    sourceIsTemplate === null ||
    (sourceIsTemplate ? isLoadingResourceTree : isLoadingTree);
  const activeTree = destinationsTree;

  // The card menu keeps the dialog mounted; it shows nothing until opened.
  if (!open) {
    return null;
  }

  if (resourceTreeError) {
    // No destinations: a template card offered project ones would move out
    // of its template.
    return (
      <Modal open={open} onClose={onClose}>
        <ModalDialog>
          <DialogTitle>{t('moveCardModal.title')}</DialogTitle>
          <DialogContent>
            <Typography color="danger">
              {resourceTreeError.message || t('failedToLoad')}
            </Typography>
          </DialogContent>
        </ModalDialog>
      </Modal>
    );
  }

  if (isLoading || !activeTree) {
    return (
      <Box padding={2}>
        <CircularProgress size="md" color="primary" />
      </Box>
    );
  }

  const moveableCards = getMoveableCards(activeTree, cardKey);

  const moveableTree = filterCards(deepCopy(activeTree) || [], (card) => {
    return moveableCards.some((moveableCard) => moveableCard.key === card.key);
  });

  const recentCards: (QueryResult<'tree'> & {
    timestamp: string;
  })[] = [];

  recents.forEach((page) => {
    const card = moveableCards.find((card) => card.key === page.key);
    if (!card) return;

    recentCards.push({
      ...card,
      timestamp: page.timestamp,
    });
  });

  const searchableCards =
    currentTab === TabEnum.RECENTS ? recentCards : moveableCards;

  return (
    <Modal
      open={open}
      onClose={() => {
        setSelected(null);
        onClose();
      }}
    >
      <ModalDialog
        sx={{
          width: { xs: '95vw', sm: 'auto' },
          minWidth: { sm: 620 },
          height: '100%',
        }}
      >
        <DialogTitle>{t('moveCardModal.title')}</DialogTitle>
        <Divider />
        <DialogContent>
          <Input
            placeholder={t('moveCardModal.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            color="primary"
            variant="outlined"
            sx={{
              marginY: 2,
              marginX: '1px',
              flex: '0 0 auto',
            }}
          />
          {search !== '' ? (
            <Box
              flex="1 1 auto"
              flexDirection="column"
              minHeight={0}
              sx={{
                overflowY: 'auto',
              }}
            >
              {searchableCards
                .filter(
                  (
                    page, // if search gets any more complex, use a better solution
                  ) =>
                    page.key.startsWith(search.toLowerCase()) ||
                    page.title.toLowerCase().startsWith(search.toLowerCase()),
                )
                .map((page) => {
                  return (
                    <Box
                      paddingY={2}
                      paddingX={3}
                      key={page.key}
                      bgcolor={
                        selected === page.key
                          ? 'primary.plainActiveBg'
                          : 'inherit'
                      }
                      onClick={() => {
                        if (selected === page.key) {
                          setSelected(null);
                        } else {
                          setSelected(page.key);
                        }
                      }}
                      sx={{
                        cursor: 'pointer',
                      }}
                    >
                      <Stack direction="row" justifyContent="space-between">
                        <Stack>
                          <Typography level="title-sm">{page.title}</Typography>
                          <Typography level="body-sm">
                            {findParentCard(activeTree, page.key)?.title ?? '-'}
                          </Typography>
                        </Stack>
                        <Typography
                          level="body-xs"
                          fontWeight={600}
                          sx={{
                            color: 'text.primary',
                          }}
                        >
                          {page.key}
                        </Typography>
                      </Stack>
                    </Box>
                  );
                })}
            </Box>
          ) : (
            <Tabs
              value={currentTab}
              onChange={(_, newValue) => setCurrentTab(newValue as TabEnum)}
              sx={{
                flex: '1 1 auto',
                flexDirection: 'column',
                display: 'flex',
                minHeight: 0,
              }}
            >
              <TabList
                sx={{
                  flex: '0 0 auto',
                }}
              >
                <Tab>{t('recents')}</Tab>
                <Tab>{t('all')}</Tab>
              </TabList>
              <TabPanel
                value={TabEnum.RECENTS}
                sx={{
                  flex: '1 1 auto',
                  flexDirection: 'column',
                  overflowY: 'auto',
                  '&:not([hidden])': { display: 'flex' },
                }}
              >
                <>
                  {recentCards.map((page) => {
                    return (
                      <Box
                        paddingY={2}
                        paddingX={3}
                        key={page.key}
                        bgcolor={
                          selected === page.key
                            ? 'primary.plainActiveBg'
                            : 'inherit'
                        }
                        onClick={() => {
                          if (selected === page.key) {
                            setSelected(null);
                          } else {
                            setSelected(page.key);
                          }
                        }}
                        sx={{
                          cursor: 'pointer',
                        }}
                      >
                        <Stack direction="row" justifyContent="space-between">
                          <Stack>
                            <Typography level="title-sm">
                              {page.title}
                            </Typography>
                            <Typography level="body-sm">
                              {findParentCard(activeTree, page.key)?.title ??
                                '-'}
                              {' • '}
                              {t('viewedAgo', {
                                time: formatDistanceToNow(
                                  new Date(page.timestamp),
                                ),
                              })}
                            </Typography>
                          </Stack>
                          <Typography
                            level="body-xs"
                            fontWeight={600}
                            sx={{
                              color: 'text.primary',
                            }}
                          >
                            {page.key}
                          </Typography>
                        </Stack>
                      </Box>
                    );
                  })}
                </>
              </TabPanel>
              <TabPanel
                value={TabEnum.ALL}
                sx={{
                  flex: '1 1 auto',
                  flexDirection: 'column',
                  overflow: 'hidden',
                  minHeight: 0,
                  '&:not([hidden])': { display: 'flex' },
                }}
              >
                <TreeMenu
                  selectedCardKey={selected}
                  onCardSelect={(node) => {
                    setSelected(node.data.key);
                  }}
                  tree={moveableTree}
                />
              </TabPanel>
            </Tabs>
          )}

          <DialogActions
            sx={{
              flex: '0 0 auto',
            }}
          >
            <Button
              onClick={move}
              disabled={selected === null || isUpdating()}
              loading={isUpdating('move')}
            >
              {t('move')}
            </Button>
            <Button
              onClick={onClose}
              variant="plain"
              color="neutral"
              disabled={isUpdating()}
            >
              {t('cancel')}
            </Button>
          </DialogActions>
        </DialogContent>
      </ModalDialog>
    </Modal>
  );
}

export default MoveCardModal;
