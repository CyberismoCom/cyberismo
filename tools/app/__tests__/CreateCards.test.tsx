// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';
import type { ButtonVariant } from '@cyberismo/model';

vi.mock('@/lib/api', () => ({
  useCard: () => ({
    createCard: vi.fn(),
    createLink: vi.fn(),
    isUpdating: () => false,
  }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: () => true,
}));
vi.mock('@/lib/hooks', () => ({
  useAppDispatch: () => vi.fn(),
  useAppRouter: () => ({ push: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));

import CreateCards from '@/components/macros/CreateCards';

const renderButton = (variant?: ButtonVariant) =>
  render(
    <CreateCards
      buttonLabel="Create a review"
      template="test/templates/review"
      macroKey="p_1"
      preview={false}
      variant={variant}
    />,
  );
const button = () => screen.getByRole('button', { name: 'Create a review' });

describe('CreateCards', () => {
  it('is a solid button without a variant', () => {
    renderButton();
    expect(button()).toHaveClass('MuiButton-variantSolid');
  });

  it.each(['solid', 'outlined', 'soft', 'plain'] as const)(
    'has the variant %s',
    (variant) => {
      renderButton(variant);
      expect(button()).toHaveClass(
        `MuiButton-variant${variant[0].toUpperCase()}${variant.slice(1)}`,
      );
    },
  );
});
