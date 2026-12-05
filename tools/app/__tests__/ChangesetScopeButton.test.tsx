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
import type { ChangeList, ChangeSetInfo } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import rootReducer from '@/lib/slices';
import { updateHidden, updateRunning } from '@/lib/slices/changesetUpdate';
import t from '@/locales/en/translation.json';
import { card } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const state = vi.hoisted(() => ({
  available: true,
  canEdit: true,
  // An update of the changeset makes an editor a reader of it.
  updating: false,
  changeSets: [] as unknown[],
  changes: undefined as unknown,
}));
const api = vi.hoisted(() => ({
  activateChangeSet: vi.fn(async () => {}),
  deactivateChangeSet: vi.fn(async () => {}),
  pathForScope: vi.fn(
    async (_pathname: string, target: { changeSetId?: string }) =>
      target.changeSetId
        ? `/projects/TST/changesets/${target.changeSetId}/cards/TST_1`
        : '/projects/TST/cards/TST_1',
  ),
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  ...api,
  useChangeSetsAvailable: () => state.available,
  useChangeSets: () => ({ data: state.changeSets }),
  useChangeSet: (id?: string | null) => ({
    data: (state.changeSets as ChangeSetInfo[]).find((each) => each.id === id),
  }),
  useChangeList: (id?: string | null) => ({
    data: id ? state.changes : undefined,
  }),
}));
vi.mock('@/lib/api/projects', () => ({
  useAvailableProjects: () => ({
    data: {
      projects: [{ prefix: 'TST', name: 'Test project' }],
      canCreateProjects: false,
    },
  }),
}));
vi.mock('@/lib/api/user', () => ({
  useUser: () => ({ user: { id: 'me', name: 'Me', role: 'editor' } }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: (_role: number, options?: { ignoreUpdating?: boolean }) =>
    state.canEdit && (!state.updating || !!options?.ignoreUpdating),
}));

const { ChangesetScopeButton, HighlightChangesSwitch } =
  await import('@/components/ChangesetScopeButton');

const changeSet = (
  id: string,
  title: string,
  overrides: Partial<ChangeSetInfo> = {},
): ChangeSetInfo => ({
  id,
  title,
  owner: { kind: 'user', id: 'me', name: 'Me' },
  created: '2026-12-03T10:00:00.000Z',
  branch: `cyberismo/changesets/${id}`,
  base: 'abc',
  status: 'active',
  active: false,
  behind: false,
  updating: false,
  reviewProgress: { reviewed: 0, cards: 1 },
  ...overrides,
});

// Each card changes its content, and each resource is one change.
const changes = (cards: number, configuration: number) =>
  ({
    counts: { cards, configuration },
    settingsChanged: false,
    resources: Array.from({ length: configuration }, (_, index) => ({
      path: `.cards/local/calculations/c${index}.lp`,
      status: 'M',
    })),
    cards: Array.from({ length: cards }, (_, index) => card(`TST_${index}`)),
  }) as unknown as ChangeList;

function Where() {
  return <div data-cy="where">{useLocation().pathname}</div>;
}

function renderAt(path: string) {
  const store = configureStore({ reducer: rootReducer });
  const bar = (
    <>
      <ChangesetScopeButton />
      <HighlightChangesSwitch />
      <Where />
    </>
  );
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/projects/:projectPrefix/changesets/:changeSetId/*"
            element={bar}
          />
          <Route path="/projects/:projectPrefix/*" element={bar} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
  return { store };
}

beforeEach(() => {
  state.available = true;
  state.canEdit = true;
  state.updating = false;
  state.changeSets = [
    changeSet('cs000001', 'Explain changesets in the docs', { active: true }),
    changeSet('cs000002', 'Update the ISMS module page'),
    changeSet('cs000003', 'Someone else', {
      owner: { kind: 'user', id: 'other', name: 'Other' },
    }),
    changeSet('cs000004', 'Merged one', { status: 'merged' }),
  ];
  state.changes = changes(3, 1);
  vi.clearAllMocks();
});

describe('ChangesetScopeButton in the project', () => {
  it('says the project, and offers to start a changeset', () => {
    renderAt('/projects/TST/cards/TST_1');
    const button = screen.getByRole('button', {
      name: t.changeset.scope.project,
    });
    expect(button).toHaveTextContent(t.changeset.scope.project);
    expect(screen.queryByTestId('highlightChangesSwitch')).toBeNull();

    fireEvent.click(button);
    expect(screen.getByText('Test project')).toBeInTheDocument();
    expect(
      screen.getByText(t.changeset.menu.editsGoToProject),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(t.changeset.menu.yourOpenChangesets),
    ).toBeInTheDocument();
  });

  it("lists only the user's open changesets, with their counts", () => {
    renderAt('/projects/TST/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    const items = screen
      .getAllByRole('menuitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      t.changeset.menu.start,
      'Explain changesets in the docs1',
      'Update the ISMS module page1',
    ]);
  });

  it('switches to a changeset and makes it the active one', async () => {
    renderAt('/projects/TST/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    fireEvent.click(
      screen.getByRole('menuitem', { name: /Update the ISMS module page/ }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/changesets/cs000002/cards/TST_1',
      ),
    );
    expect(api.activateChangeSet).toHaveBeenCalledWith('cs000002', 'TST');
  });

  it('still switches, and tells why, when the active changeset is not set', async () => {
    api.activateChangeSet.mockRejectedValueOnce(new Error('Server down'));
    const { store } = renderAt('/projects/TST/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    fireEvent.click(
      screen.getByRole('menuitem', { name: /Update the ISMS module page/ }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/changesets/cs000002/cards/TST_1',
      ),
    );
    expect(store.getState().notifications.notifications).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('Server down'),
      }),
    );
  });

  it('switches without setting the active changeset for a reader', async () => {
    state.canEdit = false;
    renderAt('/projects/TST/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    expect(
      screen.queryByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('menuitem', { name: /Explain changesets in the docs/ }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/changesets/cs000001/cards/TST_1',
      ),
    );
    expect(api.activateChangeSet).not.toHaveBeenCalled();
  });

  it('is not there when the project cannot have changesets', () => {
    state.available = false;
    renderAt('/projects/TST/cards/TST_1');
    expect(screen.queryByTestId('changesetScopeButton')).toBeNull();
  });
});

describe('ChangesetScopeButton in a changeset', () => {
  it('names the changeset, and highlights its changes with the switch', () => {
    const { store } = renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveTextContent(
      `${t.changeset.scope.changesetLabel}Explain changesets in the docs`,
    );
    expect(button).toHaveAttribute(
      'aria-label',
      'Changeset: Explain changesets in the docs. Open changeset menu',
    );
    const toggle = screen.getByRole('switch', {
      name: t.changeset.tracked.highlight,
    });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(store.getState().changeReview.highlight).toEqual({
      'TST/cs000001': true,
    });
  });

  it('opens the panel of all changes, which highlights them too', () => {
    const { store } = renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    fireEvent.click(
      screen.getByRole('menuitem', {
        name: `${t.changeset.tracked.allChanges} 4`,
      }),
    );
    expect(store.getState().changeReview).toEqual({
      highlight: { 'TST/cs000001': true },
      panelOpen: { 'TST/cs000001': true },
    });
  });

  it('tells where edits go and what the changeset has', () => {
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    expect(
      screen.getByText(/by Me\. 3 cards and 1 configuration change\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(t.changeset.menu.editsGoToChangeset),
    ).toBeInTheDocument();
    const items = screen
      .getAllByRole('menuitem')
      .map((item) => item.textContent);
    expect(
      screen.getByRole('menuitemcheckbox', {
        name: t.changeset.tracked.highlight,
      }),
    ).toHaveAttribute('aria-checked', 'false');
    expect(items).toEqual([
      `${t.changeset.tracked.allChanges}4`,
      t.changeset.update.action,
      t.changeset.tracked.mergeItem,
      t.changeset.tracked.discardItem,
      t.changeset.menu.backToProject,
      'Update the ISMS module page1',
      t.changeset.menu.start,
    ]);
    expect(
      screen.getByText(t.changeset.menu.switchChangeset),
    ).toBeInTheDocument();
  });

  it('says when it has no changes yet', () => {
    state.changes = changes(0, 0);
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    expect(screen.getByText(/No changes yet\./)).toBeInTheDocument();
    expect(
      screen.getByRole('menuitem', { name: /^All changes/ }),
    ).toHaveTextContent(new RegExp(`^${t.changeset.tracked.allChanges}0$`));
  });

  it('goes back to the project and clears the active changeset', async () => {
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    fireEvent.click(
      screen.getByRole('menuitem', { name: t.changeset.menu.backToProject }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        /^\/projects\/TST\/cards\/TST_1$/,
      ),
    );
    expect(api.deactivateChangeSet).toHaveBeenCalledWith('TST');
  });

  it('leaves the active changeset as it is when leaving another one', async () => {
    renderAt('/projects/TST/changesets/cs000002/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    fireEvent.click(
      screen.getByRole('menuitem', { name: t.changeset.menu.backToProject }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        /^\/projects\/TST\/cards\/TST_1$/,
      ),
    );
    expect(api.deactivateChangeSet).not.toHaveBeenCalled();
  });

  it('shows the project for a changeset that is closed', () => {
    state.changeSets = [
      changeSet('cs000001', 'Merged one', { status: 'merged' }),
    ];
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    expect(screen.getByTestId('changesetScopeButton')).toHaveTextContent(
      t.changeset.scope.project,
    );
    expect(screen.queryByTestId('highlightChangesSwitch')).toBeNull();
  });
});

describe('ChangesetScopeButton while the changeset updates', () => {
  beforeEach(() => {
    state.updating = true;
    state.changeSets = [
      changeSet('cs000001', 'Explain changesets in the docs', {
        active: true,
        updating: true,
        progress: { step: 33, steps: 120 },
      }),
    ];
    state.changes = undefined;
  });

  it('shows the progress of the update', () => {
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveTextContent('Changeset:Updating, change 34 of 120');
    expect(button).toHaveAccessibleName(
      'Changeset: Explain changesets in the docs. Updating, change 34 of 120',
    );
  });

  it('opens the hidden dialog of the update again', () => {
    const { store } = renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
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
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    const button = screen.getByTestId('changesetScopeButton');
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    fireEvent.click(button);
    expect(screen.getByRole('menu')).toHaveTextContent(
      t.changeset.update.readOnly,
    );
  });

  it('clears the active changeset when the user goes back to the project', async () => {
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    fireEvent.click(screen.getByTestId('changesetScopeButton'));
    expect(
      screen.getByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('menuitem', { name: t.changeset.menu.backToProject }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        /^\/projects\/TST\/cards\/TST_1$/,
      ),
    );
    expect(api.deactivateChangeSet).toHaveBeenCalledWith('TST');
  });
});
