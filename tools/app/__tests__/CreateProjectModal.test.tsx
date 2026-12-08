// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ProjectList } from '@cyberismo/model';

const navigate = vi.fn();
vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => ({}),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
vi.mock('@/lib/hooks', () => ({ useAppDispatch: () => vi.fn() }));

// The project list once the project is created.
let refreshed: ProjectList;
// Resolves the refresh of the list; the refresh waits on it while set.
let refreshing: Promise<void> | undefined;
const importable = vi.fn();
const createProject = vi.fn(async () => ({ prefix: 'new' }));
vi.mock('@/lib/api/projects', () => ({
  useProjectMutations: () => ({
    createProject,
    cloneProject: vi.fn(),
    isUpdating: () => false,
  }),
  useAvailableProjects: () => ({
    mutate: async () => {
      await refreshing;
      return refreshed;
    },
  }),
}));
vi.mock('@/lib/api/projectSettings', () => ({
  useProjectModulesImportable: (prefix?: string) => {
    importable(prefix);
    return { data: [] };
  },
  addModule: vi.fn(),
}));

vi.mock('@/components/modals/CreateProject/MethodStep', () => ({
  MethodStep: ({ onSelect }: { onSelect: (m: 'create') => void }) => (
    <button onClick={() => onSelect('create')}>create</button>
  ),
}));
vi.mock('@/components/modals/CreateProject/ProjectInfoStep', () => ({
  ProjectInfoStep: () => null,
}));
vi.mock('@/components/modals/CreateProject/projectFormUtils.js', () => ({
  canSubmitProjectForm: () => true,
}));
vi.mock('@/components/modals/CreateProject/ModulesStep', () => ({
  ModulesStep: () => <span>modules step</span>,
}));

import { CreateProjectModal } from '@/components/modals/CreateProjectModal';

const listing = (actions: ProjectList['projects'][number]['actions']) => ({
  projects: [{ prefix: 'new', name: 'New', actions }],
  actions: ['projects.create' as const],
  multiProject: true,
});

async function create() {
  render(<CreateProjectModal open onClose={vi.fn()} />);
  fireEvent.click(screen.getByText('create'));
  fireEvent.click(screen.getByText('projectDialog.next'));
}

describe('CreateProjectModal', () => {
  beforeEach(() => {
    navigate.mockClear();
    importable.mockClear();
    createProject.mockClear();
    refreshing = undefined;
  });

  it('offers modules when the user may change the new project', async () => {
    refreshed = listing(['project.read', 'cards.write', 'configuration.write']);
    await create();
    expect(await screen.findByText('modules step')).toBeInTheDocument();
    expect(importable).toHaveBeenLastCalledWith('new');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('goes straight to the new project when the user may not change its configuration', async () => {
    refreshed = listing(['project.read', 'cards.write']);
    await create();
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(screen.queryByText('modules step')).not.toBeInTheDocument();
    expect(importable).not.toHaveBeenCalledWith('new');
  });

  it('keeps Next disabled until the list is refreshed, so a second click creates nothing', async () => {
    refreshed = listing(['project.read', 'cards.write', 'configuration.write']);
    let refresh!: () => void;
    refreshing = new Promise((resolve) => (refresh = resolve));
    await create();
    await waitFor(() => expect(createProject).toHaveBeenCalledTimes(1));
    const next = screen.getByText('projectDialog.next').closest('button')!;
    expect(next).toBeDisabled();
    fireEvent.click(next);
    expect(createProject).toHaveBeenCalledTimes(1);

    refresh();
    expect(await screen.findByText('modules step')).toBeInTheDocument();
    expect(createProject).toHaveBeenCalledTimes(1);
  });
});
