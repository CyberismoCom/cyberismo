// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ProjectList, Warning } from '@cyberismo/model';

const navigate = vi.fn();
vi.mock('react-router', () => ({
  useNavigate: () => navigate,
  useParams: () => ({}),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
const dispatch = vi.fn();
vi.mock('@/lib/hooks', () => ({ useAppDispatch: () => dispatch }));

// The project list once the project is created.
let refreshed: ProjectList;
// Resolves the refresh of the list; the refresh waits on it while set.
let refreshing: Promise<void> | undefined;
const importable = vi.fn();
const createProject = vi.fn(
  async (): Promise<{ prefix: string; warnings: Warning[] }> => ({
    prefix: 'new',
    warnings: [],
  }),
);
const cloneProject = vi.fn();
vi.mock('@/lib/api/projects', () => ({
  useProjectMutations: () => ({
    createProject,
    cloneProject,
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
  MethodStep: ({ onSelect }: { onSelect: (m: 'create' | 'clone') => void }) => (
    <>
      <button onClick={() => onSelect('create')}>create</button>
      <button onClick={() => onSelect('clone')}>clone</button>
    </>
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
import { ApiCallError } from '@/lib/swr';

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
    dispatch.mockClear();
    refreshing = undefined;
  });

  it('shows each warning of the create as a warning toast', async () => {
    refreshed = listing(['project.read', 'cards.write']);
    createProject.mockResolvedValueOnce({
      prefix: 'new',
      warnings: [
        { code: 'hub-not-fetched', message: 'Could not fetch hub data' },
      ],
    });
    await create();
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    const toasts = dispatch.mock.calls.map(([action]) => action.payload);
    expect(toasts).toContainEqual(
      expect.objectContaining({
        message: 'Could not fetch hub data',
        type: 'warning',
      }),
    );
  });

  it('shows the warnings of a clone that adds no project', async () => {
    cloneProject.mockRejectedValueOnce(
      new ApiCallError(
        new Response(null, { status: 409 }),
        'All projects in the cloned repository already exist',
        {
          skippedDuplicates: ['new'],
          warnings: [
            {
              code: 'invalid-project-folder',
              message: "Skipped the folder 'repo/broken': no cardKeyPrefix",
            },
            { code: 'invalid-project-folder' },
            'not a warning',
            null,
          ],
        },
        'conflict',
      ),
    );
    render(<CreateProjectModal open onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('clone'));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'https://example.com/repo.git' },
    });
    fireEvent.click(screen.getByText('projectDialog.clone'));
    await waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    const toasts = dispatch.mock.calls.map(([action]) => action.payload);
    expect(toasts).toEqual([
      expect.objectContaining({
        message: 'All projects in the cloned repository already exist',
        type: 'error',
      }),
      expect.objectContaining({
        message: "Skipped the folder 'repo/broken': no cardKeyPrefix",
        type: 'warning',
      }),
    ]);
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
