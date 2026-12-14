// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import AppToolbar from '../components/AppToolbar';
import ExtensionSlot from '../components/ExtensionSlot';
import NoticeBanner from '../components/NoticeBanner';
import {
  useNavigationGuard,
  useOptionalKeyParam,
  useAppDispatch,
} from '@/lib/hooks';
import { Stack, styled } from '@mui/joy';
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
import { useCan } from '@/lib/auth';
import { PROJECT_NOT_FOUND_ROUTE_ID, type ResourceName } from '@/lib/constants';
import { useCallback, useEffect, useState } from 'react';
import { deriveLastPath, setLastPathForPrefix } from '@/lib/slices/project';

export type AppLayoutOutletContext = {
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
};

// The space the toolbar and any banners above it leave, so that a banner
// never makes the page scroll the toolbar away.
const Main = styled('main')(() => ({
  flex: 1,
  minHeight: 0,
}));

export default function Layout() {
  useNavigationGuard();

  const inCards = useIsInCards();
  const canEdit = useCan('cards.write');
  const canConfigure = useCan('configuration.write');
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
  const { projectPrefix } = useParams();
  const dispatch = useAppDispatch();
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
    <ProjectEventsProvider key={projectPrefix} projectPrefix={projectPrefix}>
      <Stack sx={{ height: '100vh' }}>
        <StaleConnectionBanner />
        <AppToolbar
          onCreate={(resourceType) => {
            if (inCards) {
              if (!canEdit) return;
              openModal('card')();
            } else {
              if (!canConfigure) return;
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
        <ExtensionSlot />
        <NoticeBanner />
        <AppModalsProvider
          value={{
            openCreateResourceModal,
          }}
        >
          <Main>
            <Outlet
              context={
                { drawerOpen, setDrawerOpen } satisfies AppLayoutOutletContext
              }
            />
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
      </Stack>
    </ProjectEventsProvider>
  );
}
