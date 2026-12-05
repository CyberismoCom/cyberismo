// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { Box, Stack, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useResourceTree } from '@/lib/api';
import type { ResourceName } from '@/lib/constants';
import type { AnyNode } from '@/lib/api/types';
import { isProjectModule, isResourceName } from '@/lib/resourceCounts';
import { useAppModals } from '@/lib/contexts/AppModalsContext';
import { useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import {
  CreateResourceCard,
  ModuleFilterBar,
  ResourceModuleSection,
  ResourceOverviewCard,
} from '@/components/resource-overview';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useScopedPath } from '@/lib/hooks/changeset';

function identifier(name: string) {
  const parts = name.split('/');
  return parts[parts.length - 1] || name;
}

function parseModulesParam(param: string | null): string[] {
  if (!param) return [];
  return param
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getModuleResources(nodes: AnyNode[], resourceType: ResourceName) {
  return (nodes || [])
    .filter((n) => n.type === resourceType)
    .map((n) => {
      const resourceData = 'data' in n ? n.data : undefined;
      return {
        key: n.id,
        title:
          (resourceData as { displayName?: string } | undefined)?.displayName ||
          identifier(n.name),
        description: (resourceData as { description?: string } | undefined)
          ?.description,
        to: `/configuration/${n.name}`,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

function ResourceOverviewContent({
  typedResourceType,
  modules,
  filterOptions,
  selectedModules,
  onSelectedModulesChange,
}: {
  typedResourceType: ResourceName;
  modules: Extract<AnyNode, { type: 'module' }>[];
  filterOptions: Array<{ id: string; label: string }>;
  selectedModules: string[];
  onSelectedModulesChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const { openCreateResourceModal } = useAppModals();
  const scoped = useScopedPath();
  const isAdmin = useHasMinRole(UserRole.Admin);
  const [expandedModules, setExpandedModules] = useState<
    Record<string, boolean>
  >({});
  const theme = useTheme();
  const showTwoColumns = useMediaQuery(theme.breakpoints.up('md'));
  const showThreeColumns = useMediaQuery(theme.breakpoints.up('lg'));
  const cardsPerRow = showThreeColumns ? 3 : showTwoColumns ? 2 : 1;

  const modulesToShow = useMemo(() => {
    if (selectedModules.length === 0) return modules;
    const selectedSet = new Set(selectedModules);
    return modules.filter((m) => selectedSet.has(m.name));
  }, [modules, selectedModules]);

  const showAllByDefault = selectedModules.length > 0;

  return (
    <>
      <ModuleFilterBar
        options={filterOptions}
        selected={selectedModules}
        onChange={(next) => {
          if (next.length === 0) {
            setExpandedModules({});
          }
          onSelectedModulesChange(next);
        }}
      />

      <Stack spacing={3} sx={{ mt: 2 }}>
        {modulesToShow.map((mod) => {
          const isProject = isProjectModule(mod);
          const resources = getModuleResources(
            mod.children || [],
            typedResourceType,
          );
          const isExpanded =
            showAllByDefault || isProject || Boolean(expandedModules[mod.name]);
          const visible = isExpanded
            ? resources
            : resources.slice(0, cardsPerRow);

          const showViewMore =
            !showAllByDefault && !isProject && resources.length > cardsPerRow;

          const title = isProject ? t('overview.localProject') : mod.name;

          return (
            <ResourceModuleSection
              key={mod.name}
              title={title}
              showViewMore={showViewMore}
              expanded={Boolean(expandedModules[mod.name])}
              onToggleExpanded={() =>
                setExpandedModules((prev) => ({
                  ...prev,
                  [mod.name]: !prev[mod.name],
                }))
              }
            >
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: {
                    sm: '1fr',
                    md: 'repeat(2, 1fr)',
                    lg: 'repeat(3, 1fr)',
                  },
                  gap: 2,
                }}
              >
                {isProject && isAdmin && (
                  <CreateResourceCard
                    title={t('overview.createNew', {
                      resourceType: t(
                        `newResourceModal.${typedResourceType}.name`,
                      ),
                    })}
                    onClick={() => openCreateResourceModal(typedResourceType)}
                  />
                )}
                {visible.map((r) => (
                  <ResourceOverviewCard
                    key={r.key}
                    title={r.title}
                    description={r.description}
                    to={scoped(r.to)}
                  />
                ))}
                {resources.length === 0 && !(isProject && isAdmin) && (
                  <Typography level="body-sm" textColor="text.tertiary">
                    {t('overview.none')}
                  </Typography>
                )}
              </Box>
            </ResourceModuleSection>
          );
        })}
      </Stack>
    </>
  );
}

export default function ResourceOverviewPage() {
  const { resourceType } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useTranslation();
  const { resourceTree, isLoading } = useResourceTree();

  const typedResourceType =
    resourceType && isResourceName(resourceType) ? resourceType : null;

  const groupNode = useMemo(() => {
    if (!typedResourceType) return null;
    return (
      resourceTree?.find(
        (n) => n.type === 'resourceGroup' && n.name === typedResourceType,
      ) || null
    );
  }, [resourceTree, typedResourceType]);

  const modules = useMemo(() => {
    if (!typedResourceType) return [];
    const moduleNodes = (groupNode?.children ?? []).filter(
      (n): n is Extract<AnyNode, { type: 'module' }> => n.type === 'module',
    );
    // The tree leaves out the project's node, or the whole group, when the
    // project has none of these resources. The page still shows the project,
    // where an admin creates the first one.
    const project: Extract<AnyNode, { type: 'module' }> = moduleNodes.find(
      isProjectModule,
    ) ?? {
      id: `${typedResourceType}-project`,
      type: 'module',
      name: 'project',
      prefix: '',
      readOnly: false,
      children: [],
    };
    const rest = moduleNodes.filter((m) => !isProjectModule(m));
    return [project, ...rest];
  }, [groupNode, typedResourceType]);

  const filterOptions = useMemo(
    () =>
      modules.map((m) => ({
        id: m.name,
        label: isProjectModule(m) ? t('project') : m.name,
      })),
    [modules, t],
  );

  const moduleNamesSet = useMemo(
    () => new Set(modules.map((m) => m.name)),
    [modules],
  );

  const modulesParam = searchParams.get('modules') || '';
  const selectedModules = useMemo(() => {
    return parseModulesParam(modulesParam).filter((m) => moduleNamesSet.has(m));
  }, [moduleNamesSet, modulesParam]);

  if (!typedResourceType) {
    return <div>{t('invalidResource')}</div>;
  }

  if (isLoading) {
    return <div>{t('loading')}</div>;
  }

  const selectedModulesKey = selectedModules.join(',');

  return (
    <Stack height="100%" minHeight={0}>
      <Stack flexGrow={1} minHeight={0} padding={3} sx={{ overflow: 'auto' }}>
        <Typography level="h1" sx={{ mb: 1.5 }}>
          {t(`resources.${typedResourceType}`)}
        </Typography>

        <ResourceOverviewContent
          key={`${typedResourceType}:${selectedModulesKey}`}
          typedResourceType={typedResourceType}
          modules={modules}
          filterOptions={filterOptions}
          selectedModules={selectedModules}
          onSelectedModulesChange={(next) => {
            const nextParams = new URLSearchParams(searchParams);
            if (next.length === 0) {
              nextParams.delete('modules');
            } else {
              nextParams.set('modules', next.join(','));
            }
            setSearchParams(nextParams, { replace: true });
          }}
        />
      </Stack>
    </Stack>
  );
}
