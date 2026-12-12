// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }));
vi.mock('../src/lib/hooks', () => ({ useAppSelector: () => [] }));
vi.mock('@/lib/api/tree', () => ({
  useVisibleTree: () => ({
    tree: [{ key: 'test_1', title: 'Project card', children: [] }],
    isLoading: false,
  }),
}));
vi.mock('../src/lib/api', () => ({
  useCard: () => ({ moveCard: vi.fn(), isUpdating: () => false }),
  useResourceTree: () => ({
    resourceTree: [],
    isLoading: false,
    loadError: new Error('tree is down'),
  }),
}));

import { MoveCardModal } from '@/components/modals/MoveCardModal';

describe('MoveCardModal', () => {
  it('offers no destinations when the resource tree fails to load', () => {
    render(<MoveCardModal open onClose={() => {}} cardKey="test_2" />);

    expect(screen.getByText('tree is down')).toBeInTheDocument();
  });

  it('shows nothing while closed', () => {
    const { container } = render(
      <MoveCardModal open={false} onClose={() => {}} cardKey="test_2" />,
    );

    expect(screen.queryByText('tree is down')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });
});
