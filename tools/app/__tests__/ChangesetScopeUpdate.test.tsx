// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { ChangeSetInfo } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import rootReducer from '@/lib/slices';
import { updateHidden, updateRunning } from '@/lib/slices/changesetUpdate';
import t from '@/locales/en/translation.json';

configure({ testIdAttribute: 'data-cy' });

// The scope button while an update of the changeset runs.

const state = vi.hoisted(() => ({ changeSet: undefined as unknown }));
const api = vi.hoisted(() => ({
  activateChangeSet: vi.fn(async () => {}),
  deactivateChangeSet: vi.fn(async () => {}),
  pathForScope: vi.fn(async () => '/projects/TST/cards'),
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  ...api,
  useChangeSetsAvailable: () => true,
  useChangeSets: () => ({ data: [state.changeSet] }),
  useChangeSet: (id?: string | null) => ({
    data: id ? state.changeSet : undefined,
  }),
  useChangeList: () => ({ data: undefined }),
}));
vi.mock('@/lib/api/projects', () => ({
  useAvailableProjects: () => ({
    data: { projects: [{ prefix: 'TST', name: 'Test project' }] },
  }),
}));
vi.mock('@/lib/api/user', () => ({
  useUser: () => ({ user: { id: 'me', name: 'Me', role: 'editor' } }),
}));
// An editor, whom the update makes a reader of the changeset.
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: (_role: number, options?: { ignoreUpdating?: boolean }) =>
    !!options?.ignoreUpdating,
}));

const { ChangesetScopeButton } =
  await import('@/components/ChangesetScopeButton');

const updating = (overrides: Partial<ChangeSetInfo> = {}): ChangeSetInfo => ({
  id: 'cs000001',
  title: 'Explain changesets in the docs',
  owner: { kind: 'user', id: 'me', name: 'Me' },
  created: '2026-12-03T10:00:00.000Z',
  branch: 'cyberismo/changesets/cs000001',
  base: 'abc',
  status: 'active',
  active: true,
  behind: false,
  updating: true,
  progress: { step: 33, steps: 120 },
  reviewProgress: { reviewed: 0, cards: 1 },
  ...overrides,
});

function Where() {
  return <div data-cy="where">{useLocation().pathname}</div>;
}

function renderButton() {
  const store = configureStore({ reducer: rootReducer });
  render(
    <Provider store={store}>
      <MemoryRouter
        initialEntries={['/projects/TST/changesets/cs000001/cards']}
      >
        <Routes>
          <Route
            path="/projects/:projectPrefix/changesets/:changeSetId/*"
            element={
              <>
                <ChangesetScopeButton />
                <Where />
              </>
            }
          />
          <Route path="/projects/:projectPrefix/*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
  return { store };
}

beforeEach(() => {
  state.changeSet = updating();
  vi.clearAllMocks();
});

describe('ChangesetScopeButton while the changeset updates', () => {
  it('shows the progress of the update', () => {
    renderButton();
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveTextContent('Changeset:Updating, change 34 of 120');
    expect(button).toHaveAccessibleName(
      'Changeset: Explain changesets in the docs. Updating, change 34 of 120',
    );
  });

  it('opens the hidden dialog of the update again', () => {
    const { store } = renderButton();
    act(() => {
      store.dispatch(
        updateRunning({ projectPrefix: 'TST', changeSetId: 'cs000001' }),
      );
      store.dispatch(updateHidden());
    });
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(button);
    expect(store.getState().changesetUpdate.session?.hidden).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('says in its menu why the changeset is read-only', () => {
    renderButton();
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    fireEvent.click(button);
    expect(screen.getByRole('menu')).toHaveTextContent(
      t.changeset.update.readOnly,
    );
  });

  it('clears the active changeset when the user goes back to the project', async () => {
    renderButton();
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    expect(
      screen.getByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('menuitem', { name: t.changeset.menu.backToProject }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        /^\/projects\/TST\/cards$/,
      ),
    );
    expect(api.deactivateChangeSet).toHaveBeenCalledWith('TST');
  });
});
