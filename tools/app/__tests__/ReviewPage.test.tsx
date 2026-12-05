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
import type {
  CardChange,
  CardDiff,
  ChangeList,
  ChangeSetInfo,
  OpSummary,
} from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import type * as SwrModule from '@/lib/swr';
import rootReducer from '@/lib/slices';
import { ApiCallError } from '@/lib/swr';
import t from '@/locales/en/translation.json';

configure({ testIdAttribute: 'data-cy' });

const review = t.changeset.reviewPage;

const state = vi.hoisted(() => ({
  changes: undefined as unknown,
  diffs: {} as Record<string, unknown>,
}));
const api = vi.hoisted(() => ({
  markCardReviewed: vi.fn(async () => {}),
  revalidateChangeSetSummary: vi.fn(async () => {}),
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  markCardReviewed: api.markCardReviewed,
  useChangeSet: () => ({ data: changeSet }),
  useChangeList: () => ({ data: state.changes, loadError: undefined }),
  useCardDiff: (_id: string, key?: string | null) => ({
    data: key ? state.diffs[key] : undefined,
    loadError: undefined,
    mutate: vi.fn(),
  }),
  useRevertPlan: () => ({ data: undefined, loadError: undefined }),
}));
vi.mock('@/lib/swr', async (importOriginal) => ({
  ...(await importOriginal<typeof SwrModule>()),
  revalidateChangeSetSummary: api.revalidateChangeSetSummary,
}));
vi.mock('@/lib/api/tree', () => ({ useTree: () => ({ tree: [] }) }));
vi.mock('@/lib/api/fieldTypes', () => ({
  useFieldTypes: () => ({
    fieldTypes: [{ name: 'base/fieldTypes/owner', displayName: 'Owner' }],
  }),
}));
vi.mock('@/lib/api/user', () => ({
  useUser: () => ({ user: { id: 'me', name: 'Me', role: 'editor' } }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: () => true,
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

const me = { kind: 'user' as const, id: 'me', name: 'Me Myself' };
const changeSet: ChangeSetInfo = {
  id: 'cs000001',
  title: 'Explain changesets',
  owner: me,
  created: '2026-12-03T10:00:00.000Z',
  branch: 'cyberismo/changesets/cs000001',
  base: 'abc',
  status: 'active',
  active: true,
  behind: false,
  updating: false,
  reviewProgress: { reviewed: 1, cards: 12 },
};

const op = (id: string): OpSummary => ({
  op: id,
  step: `s-${id}`,
  commit: 'c',
  kind: 'cards.edit',
  summary: `Edited content of ${id}`,
  actor: me,
  at: '2026-12-03T14:02:00.000Z',
});

const card = (n: number, overrides: Partial<CardChange> = {}): CardChange => ({
  key: `tst_${n}`,
  kind: 'modified',
  title: `Card ${n}`,
  path: `cardRoot/tst_${n}`,
  fields: [],
  contentChanged: true,
  reordered: false,
  links: { added: [], removed: [] },
  attachments: { added: [], removed: [], changed: [] },
  ops: [op(`op${n}`)],
  fingerprint: `listed-${n}`,
  reviewed: false,
  review: 'not-reviewed',
  stateChangedInProject: false,
  notices: [],
  ...overrides,
});

function changeList(): ChangeList {
  const cards = Array.from({ length: 12 }, (_, index) => card(index + 1));
  cards[0] = card(1, {
    fields: [{ name: 'base/fieldTypes/owner', before: null, after: 'Ann' }],
  });
  cards[1] = card(2, { review: 'reviewed', reviewed: true });
  cards[2] = card(3, { review: 'changed-after-review' });
  cards[3] = card(4, { stateChangedInProject: true });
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
  state.changes = list;
  state.diffs = Object.fromEntries(
    list.cards.map((change) => [change.key, diffOf(change)]),
  );
  api.markCardReviewed.mockReset().mockResolvedValue(undefined);
  api.revalidateChangeSetSummary.mockClear();
});

describe('the change list', () => {
  it('shows the counts of the change list in its headers and filter', () => {
    renderPage();
    expect(
      screen.getByText(review.sectionConfiguration.replace('{{count}}', '1')),
    ).toBeInTheDocument();
    expect(
      screen.getByText(review.sectionCards.replace('{{count}}', '12')),
    ).toBeInTheDocument();
    // The filter of all changes counts the cards and the configuration.
    expect(screen.getByTestId('reviewFilter')).toHaveTextContent(
      `${review.filter.all}: 13`,
    );
    expect(screen.getByText('1 of 12 cards reviewed')).toBeInTheDocument();
    expect(screen.getByTestId('reviewMeta')).toHaveTextContent(
      '1 of 12 cards reviewed',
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
    expect(
      within(history).getByText('Edited content of op1'),
    ).toBeInTheDocument();
  });
});
