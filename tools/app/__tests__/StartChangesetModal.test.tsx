// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import rootReducer from '@/lib/slices';
import t from '@/locales/en/translation.json';

configure({ testIdAttribute: 'data-cy' });

const state = vi.hoisted(() => ({ available: true, canEdit: true }));
const startChangeSet = vi.hoisted(() =>
  vi.fn(async (title: string) => ({ id: 'cs000001', title })),
);

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  startChangeSet,
  useChangeSetsAvailable: () => state.available,
}));
vi.mock('@/lib/api/projects', () => ({
  useAvailableProjects: () => ({
    data: {
      projects: [{ prefix: 'TST', name: 'Test project' }],
      canCreateProjects: false,
    },
  }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: () => state.canEdit,
}));

const { StartChangesetModal } =
  await import('@/components/modals/StartChangesetModal');
const { CardTreeMenu } = await import('@/components/CardTreeMenu');

function Where() {
  return <div data-cy="where">{useLocation().pathname}</div>;
}

function renderAt(path: string, ui: React.ReactNode) {
  const store = configureStore({ reducer: rootReducer });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/projects/:projectPrefix/*"
            element={
              <>
                {ui}
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  state.available = true;
  state.canEdit = true;
  startChangeSet.mockClear();
});

describe('StartChangesetModal', () => {
  it('asks for a title, and tells what the changeset starts from', () => {
    renderAt(
      '/projects/TST/cards/TST_1',
      <StartChangesetModal open onClose={vi.fn()} />,
    );
    expect(
      screen.getByRole('dialog', { name: t.changeset.start.title }),
    ).toBeInTheDocument();
    expect(screen.getByText(t.changeset.start.intro)).toBeInTheDocument();
    expect(screen.getByText(t.changeset.start.titleHelp)).toBeInTheDocument();
    expect(
      screen.getByText('The changeset starts from Test project as it is now.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: t.changeset.start.confirm }),
    ).toBeDisabled();
  });

  it('starts the changeset and goes to the same page in it', async () => {
    const onClose = vi.fn();
    renderAt(
      '/projects/TST/cards/TST_1',
      <StartChangesetModal open onClose={onClose} />,
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: t.changeset.start.titleLabel }),
      { target: { value: '  Explain changesets  ' } },
    );
    fireEvent.click(
      screen.getByRole('button', { name: t.changeset.start.confirm }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/changesets/cs000001/cards/TST_1',
      ),
    );
    expect(startChangeSet).toHaveBeenCalledWith(
      'Explain changesets',
      true,
      'TST',
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('stays open and tells why when the start fails', async () => {
    startChangeSet.mockRejectedValueOnce(new Error('No git'));
    const onClose = vi.fn();
    renderAt(
      '/projects/TST/cards/TST_1',
      <StartChangesetModal open onClose={onClose} />,
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: t.changeset.start.titleLabel }),
      { target: { value: 'Explain changesets' } },
    );
    fireEvent.click(
      screen.getByRole('button', { name: t.changeset.start.confirm }),
    );
    await waitFor(() => expect(startChangeSet).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/projects/TST/cards/TST_1',
    );
  });
});

describe('CardTreeMenu', () => {
  // The export dialog in the menu reads its paths from the URL.
  beforeEach(() => {
    window.history.replaceState(null, '', '/projects/TST/cards/TST_1');
  });
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('offers to start a changeset first', () => {
    renderAt('/projects/TST/cards/TST_1', <CardTreeMenu />);
    fireEvent.click(screen.getByTestId('projectMenuButton'));
    const items = screen.getAllByRole('menuitem');
    expect(items[0]).toHaveTextContent(t.changeset.menu.start);
    fireEvent.click(items[0]);
    expect(
      screen.getByRole('dialog', { name: t.changeset.start.title }),
    ).toBeInTheDocument();
  });

  it('does not offer it when the project cannot have changesets', () => {
    state.available = false;
    renderAt('/projects/TST/cards/TST_1', <CardTreeMenu />);
    fireEvent.click(screen.getByTestId('projectMenuButton'));
    expect(
      screen.queryByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeNull();
  });

  it('does not offer it to a reader', () => {
    state.canEdit = false;
    renderAt('/projects/TST/cards/TST_1', <CardTreeMenu />);
    fireEvent.click(screen.getByTestId('projectMenuButton'));
    expect(
      screen.queryByRole('menuitem', { name: t.changeset.menu.start }),
    ).toBeNull();
  });
});
