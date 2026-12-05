// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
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
import { MemoryRouter, Route, Routes } from 'react-router';
import type { CardChange, CardDiff, ChangeList } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import type * as SwrModule from '@/lib/swr';
import rootReducer from '@/lib/slices';
import {
  updateClosed,
  updateCompleted,
  updateRunning,
} from '@/lib/slices/changesetUpdate';
import { ApiCallError } from '@/lib/swr';
import t from '@/locales/en/translation.json';
import { card, changeSetInfo, me, op } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const review = t.changeset.reviewPage;

const state = vi.hoisted(() => ({
  changeSet: undefined as unknown,
  changes: undefined as unknown,
  diffs: {} as Record<string, unknown>,
  canEdit: true,
  // The role gates give the reader role, as they do while an update runs.
  capped: false,
  // The changeset each read of the tree and the field types was of:
  // undefined for the one in the URL, null for the project.
  scopes: [] as unknown[],
}));
const api = vi.hoisted(() => ({
  markCardReviewed: vi.fn<(...args: unknown[]) => Promise<void>>(
    async () => {},
  ),
  dropUnrecordedEdits: vi.fn<(...args: unknown[]) => Promise<void>>(
    async () => {},
  ),
  dropRecoveredEdits: vi.fn<(...args: unknown[]) => Promise<void>>(
    async () => {},
  ),
  revalidateChangeSetSummary: vi.fn(async () => {}),
  runChangeSetUpdate: vi.fn<(...args: unknown[]) => Promise<void>>(
    async () => {},
  ),
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  markCardReviewed: api.markCardReviewed,
  dropUnrecordedEdits: api.dropUnrecordedEdits,
  dropRecoveredEdits: api.dropRecoveredEdits,
  useChangeSet: () => ({ data: state.changeSet }),
  useChangeList: () => ({ data: state.changes, loadError: undefined }),
  useCardDiff: (_id: string, key?: string | null) => ({
    data: key ? state.diffs[key] : undefined,
    loadError: undefined,
    mutate: vi.fn(),
  }),
  useRevertPlan: () => ({ data: undefined, loadError: undefined }),
  useMergeCheck: () => ({ data: undefined, loadError: undefined }),
}));
vi.mock('@/lib/api/changesetUpdate', () => ({
  runChangeSetUpdate: api.runChangeSetUpdate,
}));
vi.mock('@/lib/swr', async (importOriginal) => ({
  ...(await importOriginal<typeof SwrModule>()),
  revalidateChangeSetSummary: api.revalidateChangeSetSummary,
}));
vi.mock('@/lib/api/tree', () => ({
  useTree: (_options: unknown, _prefix: unknown, changeSetId?: unknown) => {
    state.scopes.push(changeSetId);
    return { tree: [] };
  },
}));
vi.mock('@/lib/api/fieldTypes', () => ({
  useFieldTypes: (
    _options: unknown,
    _prefix: unknown,
    changeSetId?: unknown,
  ) => {
    state.scopes.push(changeSetId);
    return {
      fieldTypes: [{ name: 'base/fieldTypes/owner', displayName: 'Owner' }],
    };
  },
}));
vi.mock('@/lib/api/user', () => ({
  useUser: () => ({ user: { id: 'me', name: 'Me', role: 'editor' } }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: (_role: number, options?: { ignoreUpdating?: boolean }) =>
    state.canEdit && (!state.capped || !!options?.ignoreUpdating),
}));
// The panels measure the window, which a test has not got.
vi.mock('@/components/TwoColumnLayout', () => ({
  default: ({
    leftPanel,
    rightPanel,
  }: {
    leftPanel: ReactNode;
    rightPanel: ReactNode;
  }) => (
    <>
      <div>{leftPanel}</div>
      <div>{rightPanel}</div>
    </>
  ),
}));

const { default: ReviewPage } = await import('@/pages/changesets/review');

// Card n of the list, which "Me Myself" changed.
const cardN = (n: number, overrides: Partial<CardChange> = {}): CardChange =>
  card(`tst_${n}`, {
    title: `Card ${n}`,
    ops: [op(`op${n}`, me)],
    fingerprint: `listed-${n}`,
    ...overrides,
  });

function changeList(): ChangeList {
  const cards = Array.from({ length: 12 }, (_, index) => cardN(index + 1));
  cards[0] = cardN(1, {
    fields: [{ name: 'base/fieldTypes/owner', before: null, after: 'Ann' }],
  });
  cards[1] = cardN(2, { review: 'reviewed', reviewed: true });
  cards[2] = cardN(3, { review: 'changed-after-review' });
  cards[3] = cardN(4, { stateChangedInProject: true });
  return {
    base: 'abc',
    head: 'def',
    behind: false,
    updating: false,
    resources: [
      {
        path: '.cards/local/calculations/x/calculation.lp',
        status: 'M',
        name: 'tst/calculations/x',
      },
    ],
    settingsChanged: false,
    cards,
    steps: 12,
    reviewed: 1,
    // As the backend counts them; the page shows these numbers.
    counts: {
      cards: 12,
      created: 0,
      modified: 12,
      moved: 0,
      deleted: 0,
      reviewed: 1,
      changedAfterReview: 1,
      notReviewed: 10,
      stateChangedInProject: 1,
      configuration: 1,
    },
    notices: [],
  };
}

const diffOf = (change: CardChange): CardDiff => ({
  // The detail shows the change as the diff was read, which can be newer
  // than the list.
  change: { ...change, fingerprint: `shown-${change.key}` },
  before: null,
  after: null,
  content: [
    { kind: 'same', text: 'Intro', before: 1, after: 1 },
    { kind: 'removed', text: 'Old line', before: 2 },
    { kind: 'added', text: 'New line', after: 2 },
  ],
  attachments: [],
  history: [{ kind: 'op', op: change.ops[0] }],
});

function renderPage(change = 'card:tst_1') {
  const store = configureStore({ reducer: rootReducer });
  render(
    <Provider store={store}>
      <MemoryRouter
        initialEntries={[
          `/projects/TST/changesets/cs000001/review?change=${change}`,
        ]}
      >
        <Routes>
          <Route
            path="/projects/:projectPrefix/changesets/:changeSetId/review"
            element={<ReviewPage />}
          />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
  return { store };
}

const rows = () => screen.getAllByRole('option');
const selectedRow = () =>
  screen.getAllByRole('option').find((row) => row.ariaSelected === 'true');
const rowTitled = (title: string) =>
  rows().find((row) => within(row).queryByText(title))!;

beforeEach(() => {
  const list = changeList();
  state.changeSet = changeSetInfo();
  state.canEdit = true;
  state.capped = false;
  state.changes = list;
  state.diffs = Object.fromEntries(
    list.cards.map((change) => [change.key, diffOf(change)]),
  );
  api.markCardReviewed.mockReset().mockResolvedValue(undefined);
  api.dropUnrecordedEdits.mockReset().mockResolvedValue(undefined);
  api.dropRecoveredEdits.mockReset().mockResolvedValue(undefined);
  api.revalidateChangeSetSummary.mockClear();
  api.runChangeSetUpdate.mockClear();
});

describe('the change list', () => {
  it('shows the counts of the change list in its headers and filter', () => {
    // Counts that the rows cannot give, so that only the backend's show.
    const list = changeList();
    list.counts = {
      ...list.counts,
      cards: 300,
      reviewed: 26,
      configuration: 4,
    };
    state.changes = list;
    renderPage();
    expect(
      screen.getByText(review.sectionConfiguration.replace('{{count}}', '4')),
    ).toBeInTheDocument();
    expect(
      screen.getByText(review.sectionCards.replace('{{count}}', '300')),
    ).toBeInTheDocument();
    // The filter of all changes counts the cards and the configuration.
    expect(screen.getByTestId('reviewFilter')).toHaveTextContent(
      `${review.filter.all}: 304`,
    );
    expect(screen.getByText('26 of 300 cards reviewed')).toBeInTheDocument();
    expect(screen.getByTestId('reviewMeta')).toHaveTextContent(
      '26 of 300 cards reviewed',
    );
  });

  it('lists the configuration first, then the cards', () => {
    renderPage();
    const lists = screen.getAllByRole('listbox');
    expect(lists.map((list) => list.getAttribute('aria-label'))).toEqual([
      review.configurationList,
      review.cardsList,
    ]);
    expect(within(lists[0]).getAllByRole('option')).toHaveLength(1);
    expect(within(lists[1]).getAllByRole('option')).toHaveLength(12);
  });

  it('marks each row with its review and the state changed in the project', () => {
    renderPage();
    expect(
      within(rowTitled('Card 2')).getByRole('img', {
        name: review.mark.reviewed,
      }),
    ).toBeInTheDocument();
    expect(
      within(rowTitled('Card 3')).getByRole('img', {
        name: review.mark.changedAfterReview,
      }),
    ).toBeInTheDocument();
    expect(
      within(rowTitled('Card 4')).getByRole('img', {
        name: review.mark.stateChangedInProject,
      }),
    ).toBeInTheDocument();
    expect(
      within(rowTitled('Card 5')).queryAllByRole('img', { name: /review/ }),
    ).toHaveLength(0);
  });

  it('says the kind of a change in words and what changed', () => {
    renderPage();
    expect(rowTitled('Card 1')).toHaveTextContent('Modified · content, owner');
  });

  it('narrows the list with a search', () => {
    renderPage();
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'card 1' },
    });
    expect(rows().map((row) => row.textContent)).toEqual([
      expect.stringContaining('Card 1'),
      expect.stringContaining('Card 10'),
      expect.stringContaining('Card 11'),
      expect.stringContaining('Card 12'),
    ]);
  });
});

describe('the keys of the change list', () => {
  it('moves the selection and the focus with Up, Down, Home and End', async () => {
    renderPage();
    const first = rowTitled('Card 1');
    expect(first).toHaveAttribute('tabindex', '0');
    act(() => first.focus());

    fireEvent.keyDown(first, { key: 'ArrowDown' });
    await waitFor(() => expect(selectedRow()).toBe(rowTitled('Card 2')));
    expect(document.activeElement).toBe(rowTitled('Card 2'));

    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    await waitFor(() => expect(selectedRow()).toBe(rowTitled('Card 12')));

    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    await waitFor(() =>
      expect(selectedRow()).toBe(rowTitled('tst/calculations/x')),
    );
    expect(document.activeElement).toBe(rowTitled('tst/calculations/x'));

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(selectedRow()).toBe(rowTitled('tst/calculations/x'));
  });

  it('goes to the detail heading with Enter and back with Escape', async () => {
    renderPage();
    const first = rowTitled('Card 1');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'Enter' });
    const heading = screen.getByTestId('changeHeading');
    expect(document.activeElement).toBe(heading);
    fireEvent.keyDown(heading, { key: 'Escape' });
    expect(document.activeElement).toBe(rowTitled('Card 1'));
  });

  it('marks the card reviewed with Space, as the detail shows it', async () => {
    renderPage();
    const first = rowTitled('Card 1');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: ' ' });
    await waitFor(() =>
      expect(api.markCardReviewed).toHaveBeenCalledWith('cs000001', 'tst_1', {
        reviewed: true,
        fingerprint: 'shown-tst_1',
      }),
    );
  });

  it('takes the mark away with Space from a reviewed card', async () => {
    renderPage('card:tst_2');
    const row = rowTitled('Card 2');
    act(() => row.focus());
    fireEvent.keyDown(row, { key: ' ' });
    await waitFor(() =>
      expect(api.markCardReviewed).toHaveBeenCalledWith('cs000001', 'tst_2', {
        reviewed: false,
      }),
    );
  });

  it('goes to the next card not reviewed with N', async () => {
    renderPage();
    const first = rowTitled('Card 1');
    act(() => first.focus());
    // Card 2 is reviewed; card 3 changed after its review.
    fireEvent.keyDown(first, { key: 'n' });
    await waitFor(() => expect(selectedRow()).toBe(rowTitled('Card 3')));
    expect(document.activeElement).toBe(rowTitled('Card 3'));
  });
});

describe('a mark on a card that changed', () => {
  it('reads the card again and tells the user', async () => {
    api.markCardReviewed.mockRejectedValue(
      new ApiCallError(
        new Response(null, { status: 409 }),
        'changed',
        {},
        'conflict',
      ),
    );
    const { store } = renderPage();
    fireEvent.click(
      screen.getByRole('button', { name: review.detail.markReviewed }),
    );
    await waitFor(() =>
      expect(api.revalidateChangeSetSummary).toHaveBeenCalledWith(
        'TST',
        'cs000001',
      ),
    );
    expect(
      store.getState().notifications.notifications.map((n) => n.message),
    ).toContain(review.markStale);
  });
});

describe('the detail of a card', () => {
  it('shows the changed fields in a table and the content line by line', () => {
    renderPage();
    const table = screen.getByTestId('fieldDiff');
    expect(within(table).getByText('Owner')).toBeInTheDocument();
    expect(within(table).getByText(review.detail.empty)).toBeInTheDocument();
    expect(within(table).getByText('Ann')).toBeInTheDocument();

    const lines = screen.getAllByTestId('diffLine');
    expect(lines.map((line) => line.dataset.kind)).toEqual([
      'same',
      'removed',
      'added',
    ]);
    expect(
      within(lines[1]).getByLabelText(review.detail.removed),
    ).toHaveTextContent('−');
    expect(
      within(lines[2]).getByLabelText(review.detail.added),
    ).toHaveTextContent('+');
    expect(lines[1]).toHaveTextContent('2\u2212Old line');
    expect(screen.getByText('+1 −1 lines')).toBeInTheDocument();
  });

  it('shows the history of the card with who made each change', () => {
    renderPage();
    const history = screen.getByTestId('changeHistory');
    expect(within(history).getByText('Me Myself')).toBeInTheDocument();
    expect(within(history).getByText('Change op1')).toBeInTheDocument();
  });
});

describe('the review filter', () => {
  it('keeps the card that Space marked, and the focus on it', async () => {
    const list = changeList();
    api.markCardReviewed.mockImplementation(async () => {
      state.changes = {
        ...list,
        cards: list.cards.map((change) =>
          change.key === 'tst_1'
            ? { ...change, review: 'reviewed', reviewed: true }
            : change,
        ),
      };
    });
    renderPage();
    fireEvent.click(
      screen.getByRole('combobox', { name: review.filter.label }),
    );
    fireEvent.click(
      screen.getByRole('option', {
        name: `${review.filter.toReview}: 11`,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText('Card 2')).not.toBeInTheDocument(),
    );

    const first = rowTitled('Card 1');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: ' ' });
    await waitFor(() => expect(api.markCardReviewed).toHaveBeenCalled());
    await waitFor(() =>
      expect(rowTitled('Card 1')).toHaveAttribute('data-review', 'reviewed'),
    );
    // The marked card stays where it was, with the focus, until N moves on.
    expect(document.activeElement).toBe(rowTitled('Card 1'));
    fireEvent.keyDown(document.activeElement!, { key: 'n' });
    await waitFor(() => expect(selectedRow()).toBe(rowTitled('Card 3')));
    expect(document.activeElement).toBe(rowTitled('Card 3'));
    expect(screen.queryByText('Card 1')).not.toBeInTheDocument();
  });
});

describe('a changeset that cannot be written now', () => {
  it.each([
    {
      why: 'an update runs',
      info: { updating: true },
      markDisabled: true,
    },
    {
      why: 'it has changes not made through Cyberismo',
      info: {
        unrecordedEdits: {
          dirty: true,
          files: ['cardRoot/tst_1/index.adoc'],
          commits: [],
        },
      },
      markDisabled: false,
    },
  ])('disables what waits while $why', async ({ info, markDisabled }) => {
    state.changeSet = { ...changeSetInfo(), ...info };
    renderPage();
    expect(screen.getByTestId('undoChangesButton')).toBeDisabled();
    if (markDisabled) {
      expect(screen.getByTestId('reviewMarkButton')).toBeDisabled();
      const first = rowTitled('Card 1');
      act(() => first.focus());
      fireEvent.keyDown(first, { key: ' ' });
      await act(async () => {});
      expect(api.markCardReviewed).not.toHaveBeenCalled();
    } else {
      expect(screen.getByTestId('reviewMarkButton')).toBeEnabled();
    }
  });

  it('shows a reader no review actions, and Space does nothing', async () => {
    state.canEdit = false;
    renderPage();
    expect(screen.queryByTestId('reviewMarkButton')).not.toBeInTheDocument();
    expect(screen.queryByTestId('undoChangesButton')).not.toBeInTheDocument();
    const first = rowTitled('Card 1');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: ' ' });
    await act(async () => {});
    expect(api.markCardReviewed).not.toHaveBeenCalled();
  });
});

describe('edits that are not part of the changeset', () => {
  it.each([
    {
      which: 'unrecorded' as const,
      info: {
        unrecordedEdits: { dirty: false, files: [], commits: ['abc123'] },
      },
      cy: 'unrecordedEdits',
      text: '1 commit made with git.',
      drop: review.unrecorded.drop,
      confirm: review.unrecorded.confirm,
      called: api.dropUnrecordedEdits,
      notCalled: api.dropRecoveredEdits,
    },
    {
      which: 'recovered' as const,
      info: {
        recoveredEdits: {
          ref: 'refs/cyberismo/changesets/cs000001/recovered',
          commit: 'def456',
          at: '2026-12-04T09:00:00.000Z',
          files: ['cardRoot/tst_1/index.adoc'],
        },
      },
      cy: 'recoveredEdits',
      text: 'cardRoot/tst_1/index.adoc',
      drop: review.recovered.drop,
      confirm: review.recovered.confirm,
      called: api.dropRecoveredEdits,
      notCalled: api.dropUnrecordedEdits,
    },
  ])(
    'drops the $which edits only after the confirmation',
    async ({ info, cy, text, drop, confirm, called, notCalled }) => {
      state.changeSet = { ...changeSetInfo(), ...info };
      renderPage();
      const alert = screen.getByTestId(cy);
      expect(alert).toHaveTextContent(text);

      fireEvent.click(within(alert).getByRole('button', { name: drop }));
      const dialog = await screen.findByRole('dialog');
      expect(called).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole('button', { name: confirm }));
      await waitFor(() => expect(called).toHaveBeenCalledWith('cs000001'));
      expect(notCalled).not.toHaveBeenCalled();
    },
  );
});

describe('the update from the project', () => {
  it('starts an update from the header', () => {
    renderPage();
    const button = screen.getByTestId('updateChangesetButton');
    expect(button).toHaveTextContent(t.changeset.update.action);
    fireEvent.click(button);
    expect(api.runChangeSetUpdate).toHaveBeenCalledWith(
      expect.any(Function),
      'TST',
      'cs000001',
    );
  });

  it('waits while changes not made through Cyberismo block it', () => {
    state.changeSet = {
      ...changeSetInfo(),
      unrecordedEdits: { dirty: true, files: ['a'], commits: [] },
    };
    renderPage();
    expect(screen.getByTestId('updateChangesetButton')).toBeDisabled();
  });

  it('keeps the button, disabled, while an update runs', () => {
    state.changeSet = { ...changeSetInfo(), updating: true };
    state.capped = true;
    renderPage();
    expect(screen.getByTestId('updateChangesetButton')).toBeDisabled();
    expect(screen.queryByTestId('undoChangesButton')).not.toBeInTheDocument();
  });

  it('keeps the report of the last update one click away until closed', () => {
    const { store } = renderPage();
    act(() => {
      store.dispatch(
        updateRunning({ projectPrefix: 'TST', changeSetId: 'cs000001' }),
      );
      store.dispatch(
        updateCompleted({
          at: '2026-12-04T10:42:00.000Z',
          report: {
            status: 'updated',
            base: 'b',
            head: 'h',
            replayed: 120,
            skipped: [],
            alreadyInProject: [],
            notices: [],
            counts: {
              replayed: 120,
              asRecorded: 120,
              alreadyInProject: 0,
              applied: 0,
              skipped: 0,
            },
            problems: { validation: [], logic: [] },
            policyChecks: [{ card: 'tst_1', category: 'c', title: 'Owner' }],
          },
        }),
      );
      store.dispatch(updateClosed());
    });
    const alert = screen.getByTestId('updateReportAlert');
    expect(alert).toHaveTextContent(
      /^Updated from the project on .+\. 120 changes replayed, 1 policy check newly fails\. Show report$/,
    );
    fireEvent.click(
      within(alert).getByRole('button', {
        name: t.changeset.update.report.show,
      }),
    );
    expect(store.getState().changesetUpdate.session?.phase).toBe('report');
    act(() => {
      store.dispatch(updateClosed());
    });
    fireEvent.click(
      within(alert).getByRole('button', {
        name: t.changeset.update.report.closeAlert,
      }),
    );
    expect(screen.queryByTestId('updateReportAlert')).not.toBeInTheDocument();
  });
});

describe('a merged changeset', () => {
  it('shows its changes as merged, without marks, and links to the project', () => {
    state.changeSet = {
      ...changeSetInfo(),
      status: 'merged',
      active: false,
      merged: { at: '2026-12-04T10:42:00.000Z', by: me, commit: 'm1' },
    };
    state.scopes = [];
    renderPage();
    expect(screen.getByTestId('reviewMerged')).toBeInTheDocument();
    // Its own cards and configuration are gone; the project names them.
    expect(state.scopes.length).toBeGreaterThan(0);
    expect(state.scopes.every((scope) => scope === null)).toBe(true);
    expect(
      screen.queryByRole('button', { name: review.detail.markReviewed }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: review.backToCards }),
    ).toHaveAttribute('href', '/projects/TST/cards');
  });
});
