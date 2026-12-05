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
  within,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { UpdateProgress, UpdateResult } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import rootReducer from '@/lib/slices';
import { runChangeSetUpdate } from '@/lib/api/changesetUpdate';
import t from '@/locales/en/translation.json';
import { op, question } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const update = t.changeset.update;

const api = vi.hoisted(() => ({
  updateChangeSet: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  cancelChangeSetUpdate: vi.fn(async () => {}),
  progress: undefined as UpdateProgress | undefined,
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  updateChangeSet: api.updateChangeSet,
  cancelChangeSetUpdate: api.cancelChangeSetUpdate,
  useChangeSet: (id?: string | null) => ({
    data: id ? { id, updating: true, progress: api.progress } : undefined,
  }),
  useChangeList: () => ({
    data: { cards: [{ key: 'tst_1', title: 'Card one' }] },
  }),
}));
vi.mock('@/lib/api/fieldTypes', () => ({
  useFieldTypes: () => ({ fieldTypes: [] }),
}));
vi.mock('@/lib/api/project', () => ({
  useProject: () => ({ project: { workflows: [] } }),
}));

const { UpdateChangesetModal } =
  await import('@/components/modals/UpdateChangesetModal');

const updated = (
  overrides: Partial<Extract<UpdateResult, { status: 'updated' }>> = {},
): UpdateResult => ({
  status: 'updated',
  base: 'b',
  head: 'h',
  replayed: 120,
  skipped: [],
  alreadyInProject: [],
  notices: [],
  counts: {
    replayed: 120,
    asRecorded: 116,
    alreadyInProject: 2,
    applied: 1,
    skipped: 1,
  },
  problems: { validation: [], logic: [] },
  policyChecks: [{ card: 'tst_1', category: 'checks', title: 'Has an owner' }],
  ...overrides,
});

function Where() {
  return <div data-cy="where">{useLocation().pathname}</div>;
}

function renderModal() {
  const store = configureStore({ reducer: rootReducer });
  render(
    <Provider store={store}>
      <MemoryRouter
        initialEntries={['/projects/TST/changesets/cs000001/cards']}
      >
        <Routes>
          <Route
            path="*"
            element={
              <>
                <UpdateChangesetModal />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
  const start = () =>
    act(() => runChangeSetUpdate(store.dispatch, 'TST', 'cs000001'));
  const messages = () =>
    store.getState().notifications.notifications.map((n) => n.message);
  return { store, start, messages };
}

const dialog = () => screen.getByRole('dialog');
const click = (name: string | RegExp) =>
  fireEvent.click(within(dialog()).getByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  api.progress = undefined;
});

describe('the update dialog', () => {
  it('shows the progress of a running update, which the user can hide', async () => {
    api.progress = {
      step: 33,
      steps: 120,
      op: {
        ...op('o34'),
        summary: 'Edit content',
        card: { key: 'tst_1', title: 'Card one' },
      },
    };
    let finish: (result: UpdateResult) => void = () => {};
    api.updateChangeSet.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    const { store } = renderModal();
    let running: Promise<void> = Promise.resolve();
    act(() => {
      running = runChangeSetUpdate(store.dispatch, 'TST', 'cs000001');
    });

    expect(
      within(dialog()).getByRole('heading', { name: update.running.title }),
    ).toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Change 34 of 120');
    expect(dialog()).toHaveTextContent('33 applied');
    expect(dialog()).toHaveTextContent(
      'Edit content in Card one, by Ann Example',
    );
    expect(within(dialog()).getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '28',
    );
    // The changeset cannot be cancelled while it runs; it can be hidden.
    expect(
      within(dialog()).queryByRole('button', { name: update.stop.cancel }),
    ).toBeNull();
    click(update.running.hide);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.getState().changesetUpdate.session?.hidden).toBe(true);

    await act(async () => {
      finish({ status: 'up-to-date' });
      await running;
    });
  });

  it('asks one question at a time and sends the answers of the round in one call', async () => {
    const dependent = op('child');
    api.updateChangeSet
      .mockResolvedValueOnce({
        status: 'stopped',
        progress: { steps: 120, ops: 130 },
        questions: [
          question('transitioned:card:tst_3', {
            ops: [op('late')],
            position: { step: 96, steps: 120 },
          }),
          question('missing:card:tst_2', {
            reason: 'missing',
            choices: ['skip'],
            canApply: false,
            dependents: [dependent],
            position: { step: 34, steps: 120 },
          }),
          // Skipping the missing card skips this change: it is not asked.
          question('transitioned:card:tst_9', {
            ops: [dependent],
            position: { step: 51, steps: 120 },
          }),
        ],
      })
      .mockResolvedValueOnce(updated());
    const { store, start, messages } = renderModal();
    await start();

    // The first in the order of the changeset's history.
    expect(
      within(dialog()).getByRole('heading', {
        name: 'Decide on change 34 of 120',
      }),
    ).toBeInTheDocument();
    click('Skip this and 1 dependent change');
    expect(
      within(dialog()).getByRole('heading', {
        name: 'Decide on change 96 of 120',
      }),
    ).toBeInTheDocument();
    expect(api.updateChangeSet).toHaveBeenCalledTimes(1);

    click(update.stop.apply);
    await waitFor(() =>
      expect(
        within(dialog()).getByRole('heading', { name: update.report.title }),
      ).toBeInTheDocument(),
    );
    expect(api.updateChangeSet).toHaveBeenCalledTimes(2);
    expect(api.updateChangeSet).toHaveBeenLastCalledWith(
      'cs000001',
      {
        'missing:card:tst_2': 'skip',
        'transitioned:card:tst_3': 'apply',
      },
      'TST',
    );

    // The report counts what the user did not see happen.
    const report = within(dialog()).getByTestId('updateReport');
    expect(report).toHaveTextContent(
      '120 changes replayed. 116 applied as recorded.',
    );
    expect(report).toHaveTextContent(
      '2 changes were already in the project, so the update left them out.',
    );
    expect(report).toHaveTextContent(
      'You decided on 2 changes: 1 applied, 1 skipped.',
    );
    expect(within(report).getByTestId('updateReportChecks')).toHaveTextContent(
      '1 policy check fails that passed before. Card one: Has an owner. Go to card',
    );
    expect(store.getState().changesetUpdate.reports['TST/cs000001']).toBe(
      store.getState().changesetUpdate.session?.report,
    );
    expect(messages()).toEqual([]);

    click(update.report.review);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('where')).toHaveTextContent(
      '/projects/TST/changesets/cs000001/review',
    );
  });

  it('cancels an update at a stop', async () => {
    api.updateChangeSet.mockResolvedValueOnce({
      status: 'stopped',
      progress: { steps: 2, ops: 2 },
      questions: [question('transitioned:card:tst_1')],
    });
    const { store, start, messages } = renderModal();
    await start();
    click(update.stop.cancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.cancelChangeSetUpdate).toHaveBeenCalledWith('cs000001', 'TST');
    expect(api.updateChangeSet).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([update.cancelled]);
    expect(store.getState().changesetUpdate.session).toBeNull();
  });

  it('tells when there is nothing to update, and when the update failed', async () => {
    api.updateChangeSet
      .mockResolvedValueOnce({ status: 'up-to-date' })
      .mockResolvedValueOnce({ status: 'failed', message: 'A hook threw' });
    const { start, messages } = renderModal();
    await start();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(messages()).toEqual([update.upToDate]);
    await start();
    expect(messages()[1]).toBe(
      'The update failed, and the changeset is as it was before the update: A hook threw',
    );
  });
});
