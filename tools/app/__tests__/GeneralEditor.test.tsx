// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import type { GeneralSettings, GenericNode } from '@/lib/api/types';

const updateProject = vi.fn();
const renamePrefix = vi.fn();

const general: GeneralSettings = {
  name: 'Test project',
  cardKeyPrefix: 'old',
  description: 'Saved description',
  category: '',
  modules: [],
  gitRemoteUrl: null,
};

vi.mock('@/lib/api', () => ({
  useProjectSettings: () => ({ general, isLoading: false }),
  usePublicKey: () => ({ publicKey: undefined }),
  useProjectSettingsMutations: () => ({
    updateProject: (...args: unknown[]) => updateProject(...args),
    renamePrefix: (...args: unknown[]) => renamePrefix(...args),
    isUpdating: () => false,
  }),
}));
vi.mock('@/lib/auth', () => ({
  useCan: (action: string) => action === 'configuration.write',
  useCanWriteCard: () => true,
}));
vi.mock('@/components/config-editors/BaseEditor', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/components/config-editors/ModulesSection', () => ({
  default: () => null,
}));
vi.mock('@/components/config-editors/HubsSection', () => ({
  default: () => null,
}));

const { store } = await import('@/lib/store');
const { GeneralEditor } =
  await import('@/components/config-editors/GeneralEditor');

const node = {
  id: 'general-project',
  type: 'general',
  name: 'project',
  data: { name: general.name, cardKeyPrefix: 'old', modules: [] },
} as unknown as GenericNode<'general'>;

// The app layout is keyed by the prefix, so a rename remounts the editor.
function KeyedEditor() {
  const { projectPrefix } = useParams();
  return (
    <>
      <span data-testid="prefix">{projectPrefix}</span>
      <GeneralEditor key={projectPrefix} node={node} />
    </>
  );
}

const renderEditor = () =>
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/workspaces/old/configuration/general']}>
        <Routes>
          <Route
            path="/workspaces/:projectPrefix/configuration/general"
            element={<KeyedEditor />}
          />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );

const saveWithKeyboard = (input: HTMLElement) =>
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });

beforeEach(() => {
  updateProject.mockReset();
  renamePrefix.mockReset();
});

describe('GeneralEditor', () => {
  it('moves to the new prefix and keeps unsaved edits after a rename', async () => {
    renamePrefix.mockResolvedValue('new');
    renderEditor();

    fireEvent.change(screen.getByLabelText('Workspace description'), {
      target: { value: 'Unsaved description' },
    });
    const prefix = screen.getByLabelText('Card key prefix');
    fireEvent.change(prefix, { target: { value: 'new' } });
    saveWithKeyboard(prefix);

    await waitFor(() =>
      expect(screen.getByTestId('prefix')).toHaveTextContent('new'),
    );
    expect(renamePrefix).toHaveBeenCalledWith('new');
    expect(updateProject).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Workspace description')).toHaveValue(
      'Unsaved description',
    );
  });

  it('stays on the old prefix when the rename fails', async () => {
    renamePrefix.mockRejectedValue(new Error('Rename refused'));
    renderEditor();

    const prefix = screen.getByLabelText('Card key prefix');
    fireEvent.change(prefix, { target: { value: 'new' } });
    saveWithKeyboard(prefix);

    await waitFor(() => expect(renamePrefix).toHaveBeenCalled());
    expect(screen.getByTestId('prefix')).toHaveTextContent('old');
  });
});
