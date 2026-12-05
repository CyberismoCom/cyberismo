// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import t from '@/locales/en/translation.json';

// The Playwright suite picks templates with `.locator('.templateCard')` in six
// places, and those tests cannot run in this environment. This pins the class
// so a refactor of the card cannot quietly break them.

vi.mock('@/lib/api', () => ({
  useTemplates: () => ({
    templates: [
      {
        name: 'base/templates/page',
        displayName: 'Page',
        category: 'Pages',
        description: 'An empty page',
      },
      {
        name: 'base/templates/decision',
        displayName: 'Decision',
        category: 'Records',
        description: 'A decision record',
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

describe('NewCardModal template picker', () => {
  it('keeps the templateCard hook the e2e suite selects on', () => {
    render(<NewCardModal open onClose={vi.fn()} cardKey="base_1" />);

    const cards = document.querySelectorAll('.templateCard');
    expect(cards).toHaveLength(2);
    expect(screen.getByText('Page')).toBeInTheDocument();
    expect(screen.getByText('Decision')).toBeInTheDocument();
  });

  it('groups templates under their category', () => {
    render(<NewCardModal open onClose={vi.fn()} cardKey="base_1" />);

    expect(screen.getByText('Pages')).toBeInTheDocument();
    expect(screen.getByText('Records')).toBeInTheDocument();
  });
});

describe('NewCardModal create button', () => {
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

  it('says where the new card goes', () => {
    const { unmount } = render(
      <NewCardModal open onClose={vi.fn()} cardKey="base_1" />,
      { wrapper: inScope('/projects/base/cards/base_1') },
    );
    expect(screen.getByRole('button', { name: t.create })).toBeInTheDocument();
    unmount();

    render(<NewCardModal open onClose={vi.fn()} cardKey="base_1" />, {
      wrapper: inScope('/projects/base/changesets/cs000001/cards/base_1'),
    });
    expect(
      screen.getByRole('button', { name: t.changeset.write.create }),
    ).toBeInTheDocument();
  });
});
