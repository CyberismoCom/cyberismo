// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import type { RevertPlan, StopQuestion } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import rootReducer from '@/lib/slices';
import { ApiCallError } from '@/lib/swr';
import t from '@/locales/en/translation.json';
import { op } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const revert = t.changeset.reviewPage.revert;

const api = vi.hoisted(() => ({
  revertCard: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({})),
  plan: {
    data: undefined as unknown,
    loadError: undefined,
    mutate: vi.fn(async () => undefined),
  },
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  revertCard: api.revertCard,
  useRevertPlan: () => api.plan,
}));

const { RevertCardModal } =
  await import('@/components/changeset/RevertCardModal');

const plan: RevertPlan = {
  planId: 'plan-1',
  drop: [op('op1')],
  collateral: [],
  dependents: [],
};

const question = (id: string): StopQuestion => ({
  id,
  reason: 'missing',
  ops: [op('op2')],
  dependents: [],
  project: { before: null, after: null },
  details: {} as StopQuestion['details'],
  choices: ['skip'],
  canApply: false,
  position: { step: 2, steps: 2 },
  message: `A later change needs ${id}`,
});

function renderModal() {
  const store = configureStore({ reducer: rootReducer });
  const onClose = vi.fn();
  render(
    <Provider store={store}>
      <RevertCardModal
        open
        onClose={onClose}
        changeSetId="cs000001"
        cardKey="tst_1"
        title="Card 1"
        titleOf={(key) => key}
      />
    </Provider>,
  );
  const messages = () =>
    store.getState().notifications.notifications.map((n) => ({
      message: n.message,
      type: n.type,
    }));
  return { onClose, messages };
}

const confirm = (name: string) =>
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name }),
  );

beforeEach(() => {
  api.plan.data = plan;
  api.plan.mutate.mockClear();
  api.revertCard.mockReset();
});

describe('undoing the changes to a card', () => {
  it('shows the questions of a revert that stops, then skips them', async () => {
    api.revertCard
      .mockResolvedValueOnce({
        status: 'stopped',
        questions: [question('missing:op:op2'), question('missing:op:op3')],
        progress: { steps: 1, ops: 1 },
      })
      .mockResolvedValueOnce({
        status: 'updated',
        base: 'a',
        head: 'b',
        replayed: 0,
        skipped: [],
        alreadyInProject: [],
      });
    const { onClose } = renderModal();

    confirm(revert.confirm);
    await waitFor(() =>
      expect(screen.getByTestId('revertQuestions')).toBeInTheDocument(),
    );
    expect(api.revertCard).toHaveBeenLastCalledWith(
      'cs000001',
      'tst_1',
      'plan-1',
      undefined,
    );
    expect(
      screen.getByText('A later change needs missing:op:op2'),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    confirm(revert.skipConfirm);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.revertCard).toHaveBeenLastCalledWith(
      'cs000001',
      'tst_1',
      'plan-1',
      { 'missing:op:op2': 'skip', 'missing:op:op3': 'skip' },
    );
  });

  it('reads the plan again when it is out of date, and stays open', async () => {
    api.revertCard.mockRejectedValueOnce(
      new ApiCallError(
        new Response(null, { status: 409 }),
        'stale plan',
        {},
        'conflict',
      ),
    );
    const { onClose, messages } = renderModal();

    confirm(revert.confirm);
    await waitFor(() => expect(api.plan.mutate).toHaveBeenCalled());
    expect(messages()).toContainEqual({
      message: revert.stale,
      type: 'warning',
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('revertPlan')).toBeInTheDocument();
  });
});
