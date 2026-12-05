// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { useWriteLabel, type WriteLabel } from '@/lib/hooks/changeset';
import { CountBadge } from '@/components/CountBadge';
import t from '@/locales/en/translation.json';

vi.mock('@/lib/api', () => ({
  useTemplates: () => ({
    templates: [
      {
        name: 'base/templates/page',
        displayName: 'Page',
        category: 'Pages',
        description: 'An empty page',
      },
    ],
  }),
  useCard: () => ({
    createCard: vi.fn(),
    card: null,
    isUpdating: () => false,
  }),
}));
vi.mock('@/lib/hooks', () => ({
  useAppDispatch: () => vi.fn(),
  useAppRouter: () => ({ push: vi.fn() }),
}));

const { NewCardModal } = await import('@/components/modals/NewCardModal');

const inScope =
  (path: string) =>
  ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/projects/:projectPrefix/changesets/:changeSetId/*"
          element={children}
        />
        <Route path="/projects/:projectPrefix/*" element={children} />
      </Routes>
    </MemoryRouter>
  );

const PROJECT = '/projects/TST/cards/TST_1';
const CHANGESET = '/projects/TST/changesets/cs000001/cards/TST_1';

describe('useWriteLabel', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  const label = (path: string, name: WriteLabel, options?: object) =>
    renderHook(
      () => useWriteLabel()(name, options as Record<string, unknown>),
      {
        wrapper: inScope(path),
      },
    ).result.current;

  it('keeps the labels of the project as they are', () => {
    expect(label(PROJECT, 'save')).toBe(t.save);
    expect(label(PROJECT, 'create')).toBe(t.create);
    expect(label(PROJECT, 'delete')).toBe(t.delete);
    expect(label(PROJECT, 'move')).toBe(t.move);
    expect(label(PROJECT, 'createLinks')).toBe(t.createLinks.create);
    expect(label(PROJECT, 'remove')).toBe(t.cleanConfirm);
  });

  it('names the changeset in a changeset', () => {
    expect(label(CHANGESET, 'save')).toBe('Save to changeset');
    expect(label(CHANGESET, 'create')).toBe('Create in changeset');
    expect(label(CHANGESET, 'createLinks')).toBe('Create in changeset');
    expect(label(CHANGESET, 'add')).toBe('Add to changeset');
    expect(label(CHANGESET, 'addState')).toBe('Add state to changeset');
    expect(label(CHANGESET, 'delete')).toBe('Delete in changeset');
    expect(label(CHANGESET, 'move')).toBe('Move card in changeset');
    expect(label(CHANGESET, 'remove')).toBe('Remove in changeset');
    expect(label(CHANGESET, 'update')).toBe('Update in changeset');
    expect(
      label(CHANGESET, 'createResource', { resourceType: 'card type' }),
    ).toBe('Create card type in changeset');
  });

  it('tells a changeset from the URL outside the routes', () => {
    window.history.replaceState(null, '', CHANGESET);
    const { result } = renderHook(() => useWriteLabel()('save'));
    expect(result.current).toBe('Save to changeset');
  });
});

describe('write labels in dialogs', () => {
  it('says where the new card goes', () => {
    const { unmount } = render(
      <NewCardModal open onClose={vi.fn()} cardKey="TST_1" />,
      { wrapper: inScope(PROJECT) },
    );
    expect(screen.getByRole('button', { name: t.create })).toBeInTheDocument();
    unmount();

    render(<NewCardModal open onClose={vi.fn()} cardKey="TST_1" />, {
      wrapper: inScope(CHANGESET),
    });
    expect(
      screen.getByRole('button', { name: 'Create in changeset' }),
    ).toBeInTheDocument();
  });
});

describe('CountBadge', () => {
  it('is a circle up to two digits and a pill from three', () => {
    const { container, rerender } = render(<CountBadge count={42} />);
    const badge = () => container.firstElementChild as HTMLElement;
    expect(badge()).toHaveTextContent('42');
    expect(getComputedStyle(badge()).borderRadius).toBe('50%');

    rerender(<CountBadge count={302} />);
    expect(badge()).toHaveTextContent('302');
    expect(getComputedStyle(badge()).borderRadius).not.toBe('50%');
    expect(getComputedStyle(badge()).width).toBe('auto');
  });
});
