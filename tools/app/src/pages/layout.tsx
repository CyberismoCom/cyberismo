// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import AppToolbar from '../components/AppToolbar';
import ExtensionSlot from '../components/ExtensionSlot';
import {
  useNavigationGuard,
  useOptionalKeyParam,
  useAppDispatch,
} from '@/lib/hooks';
import { Box, CircularProgress, Stack, styled } from '@mui/joy';
import { Outlet, useLocation, useMatches, useParams } from 'react-router';
import {
  NewCardModal,
  NewFieldTypeModal,
  NewCardTypeModal,
} from '../components/modals';
import {
  NewCalculationModal,
  NewGraphModelModal,
  NewGraphViewModal,
  NewLinkTypeModal,
  NewReportModal,
  NewSkillModal,
  NewTemplateModal,
  NewWorkflowModal,
} from '../components/modals/resource-forms';
import { useIsInCards } from '../lib/hooks';
import { useModals } from '@/lib/utils';
import { NewTemplateCardModal } from '../components/modals/resource-forms/NewTemplateCardModal';
import { useConfigTemplateCreationContext } from '@/lib/hooks';
import { AppModalsProvider } from '@/lib/contexts/AppModalsProvider';
import { ProjectEventsProvider } from '@/lib/contexts/ProjectEventsProvider';
import StaleConnectionBanner from '../components/StaleConnectionBanner';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { PROJECT_NOT_FOUND_ROUTE_ID, type ResourceName } from '@/lib/constants';
import { useCallback, useEffect, useState } from 'react';
import { deriveLastPath, setLastPathForPrefix } from '@/lib/slices/project';
import { useChangeSet } from '@/lib/api/changesets';
import { useCreatesCards } from '@/lib/hooks/changeset';
import { pageOfPath } from '@/lib/changesetScope';
import { ChangeSetUnavailable } from '@/components/changeset/ChangeSetUnavailable';
import { UpdateChangesetModal } from '@/components/modals/UpdateChangesetModal';
import {
  CHANGE_BAR_HEIGHT,
  ChangeNavigationBar,
} from '@/components/changeset/tracked/ChangeNavigationBar';
import { AllChangesPanel } from '@/components/changeset/tracked/AllChangesPanel';
import { useHighlightChanges } from '@/lib/hooks/trackedChanges';

export type AppLayoutOutletContext = {
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
};

const Main = styled('main')(() => ({
  height: 'calc(100vh - 44px)', // 44px is the height of the toolbar
  flexGrow: 1,
}));

export default function Layout() {
  useNavigationGuard();

  const inCards = useIsInCards();
  const createsCards = useCreatesCards();
  const canEdit = useHasMinRole(UserRole.Editor);
  const isAdmin = useHasMinRole(UserRole.Admin);
  const { templateResource, parentCardKey } =
    useConfigTemplateCreationContext();
  const { modalOpen, openModal, closeModal } = useModals({
    card: false,
    cardTypes: false,
    calculations: false,
    fieldTypes: false,
    graphModels: false,
    graphViews: false,
    linkTypes: false,
    reports: false,
    skills: false,
    templates: false,
    workflows: false,
    templateCard: false,
  });
  const key = useOptionalKeyParam();
  const location = useLocation();
  const { projectPrefix, changeSetId } = useParams();
  // In a changeset, its pages show only while it is open. Its review page
  // shows after a merge too: what it merged, read from its merge commit.
  const { data: changeSet, loadError: changeSetError } =
    useChangeSet(changeSetId);
  const changeSetOpen = !changeSetId || changeSet?.status === 'active';
  const mergedReview =
    changeSet?.status === 'merged' &&
    pageOfPath(location.pathname).split('/')[1] === 'review';
  const changeSetClosed =
    !!changeSetId &&
    !mergedReview &&
    (!!changeSetError || (!!changeSet && changeSet.status !== 'active'));
  const dispatch = useAppDispatch();
  const highlight = useHighlightChanges();
  const notFound = useMatches().some(
    (match) => match.id === PROJECT_NOT_FOUND_ROUTE_ID,
  );

  useEffect(() => {
    if (!projectPrefix || notFound) return;
    const lastPath = deriveLastPath(location.pathname, projectPrefix);
    if (lastPath) {
      dispatch(setLastPathForPrefix({ prefix: projectPrefix, path: lastPath }));
    }
  }, [projectPrefix, location.pathname, notFound, dispatch]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [prevInCards, setPrevInCards] = useState(inCards);

  if (prevInCards !== inCards) {
    setPrevInCards(inCards);
    if (!inCards) setDrawerOpen(false);
  }

  const openCreateResourceModal = useCallback(
    (resourceType: ResourceName) => {
      openModal(resourceType)();
    },
    [openModal],
  );

  return (
    <ProjectEventsProvider
      key={`${projectPrefix}/${changeSetId ?? ''}`}
      projectPrefix={projectPrefix}
      changeSetId={changeSetId}
      enabled={changeSetOpen}
    >
      <Stack>
        <StaleConnectionBanner />
        <AppToolbar
          onCreate={(resourceType) => {
            if (createsCards) {
              if (!canEdit) return;
              openModal('card')();
            } else {
              if (!isAdmin) return;
              if (!resourceType) {
                console.warn(
                  'No resource type provided when creating a new resource',
                );
                return;
              }
              openModal(resourceType)();
            }
          }}
          onMenuClick={() => setDrawerOpen(true)}
        />
        {highlight.on && !changeSetClosed && <ChangeNavigationBar />}
        <ExtensionSlot />
        <AppModalsProvider
          value={{
            openCreateResourceModal,
          }}
        >
          <Main
            sx={{
              height: `calc(100vh - ${44 + (highlight.on && !changeSetClosed ? CHANGE_BAR_HEIGHT : 0)}px)`,
              display: 'flex',
            }}
          >
            <Box flexGrow={1} minWidth={0} height="100%">
              {changeSetClosed ? (
                <ChangeSetUnavailable
                  changeSet={changeSet}
                  error={changeSetError}
                />
              ) : changeSetOpen || mergedReview ? (
                <Outlet
                  context={
                    {
                      drawerOpen,
                      setDrawerOpen,
                    } satisfies AppLayoutOutletContext
                  }
                />
              ) : (
                <Box padding={2}>
                  <CircularProgress size="md" color="primary" />
                </Box>
              )}
            </Box>
            {highlight.panelOpen && !changeSetClosed && <AllChangesPanel />}
          </Main>
        </AppModalsProvider>
        <NewCardModal
          open={modalOpen.card}
          onClose={closeModal('card')}
          cardKey={key}
        />
        <NewFieldTypeModal
          open={modalOpen.fieldTypes}
          onClose={closeModal('fieldTypes')}
        />
        <NewCardTypeModal
          open={modalOpen.cardTypes}
          onClose={closeModal('cardTypes')}
        />
        <NewCalculationModal
          open={modalOpen.calculations}
          onClose={closeModal('calculations')}
        />
        <NewGraphModelModal
          open={modalOpen.graphModels}
          onClose={closeModal('graphModels')}
        />
        <NewGraphViewModal
          open={modalOpen.graphViews}
          onClose={closeModal('graphViews')}
        />
        <NewLinkTypeModal
          open={modalOpen.linkTypes}
          onClose={closeModal('linkTypes')}
        />
        <NewReportModal
          open={modalOpen.reports}
          onClose={closeModal('reports')}
        />
        <NewSkillModal open={modalOpen.skills} onClose={closeModal('skills')} />
        <NewTemplateModal
          open={modalOpen.templates}
          onClose={closeModal('templates')}
        />
        <NewTemplateCardModal
          open={modalOpen.templateCard}
          onClose={closeModal('templateCard')}
          templateResource={templateResource}
          parentCardKey={parentCardKey}
        />
        <NewWorkflowModal
          open={modalOpen.workflows}
          onClose={closeModal('workflows')}
        />
        <UpdateChangesetModal />
      </Stack>
    </ProjectEventsProvider>
  );
}
