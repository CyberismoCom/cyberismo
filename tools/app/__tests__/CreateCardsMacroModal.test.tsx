// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { CreateCardsMacroModal } from '@/components/macro-editors';
import '@/lib/i18n';

vi.mock('@/lib/api/templates', () => ({
  useTemplates: () => ({
    templates: [{ name: 'test/templates/review', displayName: 'Review' }],
    isLoading: false,
  }),
}));

const onInsert = vi.fn();
const onClose = vi.fn();

const dialog = () => within(screen.getByRole('dialog'));
const pick = (combobox: RegExp, option: string) => {
  fireEvent.click(dialog().getByRole('combobox', { name: combobox }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};
const insert = () => fireEvent.click(dialog().getByText('Insert macro'));

describe('CreateCardsMacroModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    render(
      <CreateCardsMacroModal open onClose={onClose} onInsert={onInsert} />,
    );
  });

  it('leaves out the variant of a solid button', async () => {
    pick(/^Template/, 'Review');
    insert();
    await waitFor(() =>
      expect(onInsert).toHaveBeenCalledWith({
        template: 'test/templates/review',
        buttonLabel: 'Create Review',
      }),
    );
  });

  it('includes another variant', async () => {
    pick(/^Template/, 'Review');
    pick(/^Button style/, 'Outlined');
    insert();
    await waitFor(() =>
      expect(onInsert).toHaveBeenCalledWith({
        template: 'test/templates/review',
        buttonLabel: 'Create Review',
        variant: 'outlined',
      }),
    );
  });
});
