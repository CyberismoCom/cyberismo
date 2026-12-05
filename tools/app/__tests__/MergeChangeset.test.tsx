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
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { ChangeList, MergeCheck, MergeRefusal } from '@cyberismo/model';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import type * as SwrModule from '@/lib/swr';
import rootReducer from '@/lib/slices';
import { ReviewHeader } from '@/components/changeset/ReviewHeader';
import t from '@/locales/en/translation.json';
import { ann, card, changeSetInfo, me, op } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const merge = t.changeset.merge;
const discard = t.changeset.discard;

const state = vi.hoisted(() => ({
  check: undefined as unknown,
  checkError: undefined as unknown,
  canEdit: true,
}));
const api = vi.hoisted(() => ({
  mergeChangeSet: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  discardChangeSet: vi.fn<(...args: unknown[]) => Promise<void>>(),
  projectPathFor: vi.fn(
    async (prefix: string, key?: string) =>
      `/projects/${prefix}/cards${key ? `/${key}` : ''}`,
  ),
  checkAgain: vi.fn(async () => undefined),
  revalidateChangeSetSummary: vi.fn(async () => {}),
}));

vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  mergeChangeSet: api.mergeChangeSet,
  discardChangeSet: api.discardChangeSet,
  projectPathFor: api.projectPathFor,
  useMergeCheck: (id: string | null) => ({
    data: id ? state.check : undefined,
    loadError: id ? state.checkError : undefined,
    mutate: api.checkAgain,
  }),
}));
vi.mock('@/lib/api/changesetUpdate', () => ({
  runChangeSetUpdate: vi.fn(),
}));
vi.mock('@/lib/swr', async (importOriginal) => ({
  ...(await importOriginal<typeof SwrModule>()),
  revalidateChangeSetSummary: api.revalidateChangeSetSummary,
}));
vi.mock('@/lib/api/projects', () => ({
  useAvailableProjects: () => ({
    data: { projects: [{ prefix: 'TST', name: 'Test project' }] },
  }),
}));
vi.mock('@/lib/api/logicPrograms', () => ({
  useLogicPrograms: (name: string | null) => ({
    logicPrograms: name ? { logicProgram: `program of ${name}` } : undefined,
    error: undefined,
  }),
}));
vi.mock('@/lib/auth', () => ({
  UserRole: { Reader: 0, Editor: 1, Admin: 2 },
  useHasMinRole: () => state.canEdit,
}));

// Three cards, one of them reviewed, by two authors; one configuration
// change; seven steps.
function changeList(): ChangeList {
  return {
    base: 'abc',
    head: 'head1',
    behind: false,
    updating: false,
    resources: [],
    settingsChanged: true,
    cards: [
      card('tst_1', { review: 'reviewed', reviewed: true }),
      card('tst_2', { ops: [op('o2', me)] }),
      card('tst_3'),
    ],
    steps: 7,
    reviewed: 1,
    counts: {
      cards: 3,
      created: 0,
      modified: 3,
      moved: 0,
      deleted: 0,
      reviewed: 1,
      changedAfterReview: 0,
      notReviewed: 2,
      stateChangedInProject: 0,
      configuration: 1,
    },
    notices: [],
  };
}

const mergeable = (overrides: Partial<MergeCheck> = {}): MergeCheck => ({
  head: 'head1',
  projectHead: 'abc',
  canMerge: true,
  refusals: [],
  contentChecked: true,
  warnings: [],
  ...overrides,
});

const refused = (refusal: MergeRefusal): MergeCheck =>
  mergeable({ canMerge: false, refusals: [refusal] });

// Where the app went, so that a test can see it.
function Where() {
  const location = useLocation();
  return <div data-cy="where">{location.pathname}</div>;
}

function renderHeader(
  changeSet = changeSetInfo(),
  changes: ChangeList | undefined = changeList(),
) {
  const store = configureStore({ reducer: rootReducer });
  render(
    <Provider store={store}>
      <MemoryRouter
        initialEntries={['/projects/TST/changesets/cs000001/review']}
      >
        <Routes>
          <Route
            path="/projects/TST/changesets/cs000001/review"
            element={
              <ReviewHeader
                projectPrefix="TST"
                changeSet={changeSet}
                changes={changes}
                unrecorded={changes?.unrecordedEdits}
                canEdit={state.canEdit}
                titleOf={(key) => `Card ${key}`}
                onShowCard={() => {}}
                basePath="/projects/TST/changesets/cs000001"
                cardKey="tst_2"
              />
            }
          />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
  return { store };
}

const mergeButton = () => screen.getByTestId('mergeChangesetButton');
const updateButton = () => screen.getByTestId('updateChangesetButton');
const isSolid = (button: HTMLElement) =>
  button.className.includes('variantSolid');

beforeEach(() => {
  state.check = mergeable();
  state.checkError = undefined;
  state.canEdit = true;
  api.mergeChangeSet.mockReset().mockResolvedValue({
    commit: 'm1',
    cards: { updated: [], removed: [] },
    warnings: [],
  });
  api.discardChangeSet.mockReset().mockResolvedValue(undefined);
  api.projectPathFor.mockClear();
  api.checkAgain.mockClear();
  api.revalidateChangeSetSummary.mockClear();
});

describe('the actions of the review page', () => {
  it('makes Merge the primary action when nothing refuses it', () => {
    renderHeader();
    expect(mergeButton()).toBeEnabled();
    expect(isSolid(mergeButton())).toBe(true);
    expect(isSolid(updateButton())).toBe(false);
    expect(screen.getByTestId('discardChangesetButton')).toBeEnabled();
    expect(screen.queryByTestId('mergeBlocked')).toBeNull();
  });

  it('waits for the merge check before Merge is available', () => {
    state.check = undefined;
    renderHeader();
    expect(mergeButton()).toBeDisabled();
  });

  it('does not offer a merge of a check made on other changes', () => {
    state.check = mergeable({ head: 'older' });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
  });

  it('shows no actions to a reader, nor why Merge is not available', () => {
    state.canEdit = false;
    state.check = refused({
      code: 'project-uncommitted',
      message: 'uncommitted',
      details: { files: ['cardRoot/tst_9/index.adoc'] },
    });
    renderHeader();
    expect(screen.queryByTestId('mergeChangesetButton')).toBeNull();
    expect(screen.queryByTestId('discardChangesetButton')).toBeNull();
    expect(screen.queryByTestId('mergeBlocked')).toBeNull();
  });

  it('does not offer a merge while an update runs, whatever the check says', () => {
    renderHeader(changeSetInfo({ updating: true }));
    expect(mergeButton()).toBeDisabled();
  });

  it('says when the merge check could not run, and checks again', () => {
    state.check = undefined;
    state.checkError = new Error('the logic engine stopped');
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    const alert = screen.getByTestId('mergeBlocked');
    expect(alert).toHaveTextContent(merge.blocked.checkFailed);
    expect(alert).toHaveTextContent('the logic engine stopped');
    fireEvent.click(
      within(alert).getByRole('button', { name: merge.blocked.checkAgain }),
    );
    expect(api.checkAgain).toHaveBeenCalled();
  });
});

describe('a merge that is refused', () => {
  it('makes Update the primary action when the project has moved on', () => {
    state.check = refused({
      code: 'changeset-behind',
      message: 'behind',
      details: {},
    });
    renderHeader(changeSetInfo({ behind: true }));
    expect(mergeButton()).toBeDisabled();
    expect(isSolid(updateButton())).toBe(true);
    expect(screen.getByTestId('reviewBehind')).toHaveTextContent(
      t.changeset.reviewPage.header.behind,
    );
    expect(screen.queryByTestId('mergeBlocked')).toBeNull();
  });

  it('names the cause when the check alone says the changeset is behind', () => {
    state.check = refused({
      code: 'changeset-behind',
      message: 'behind',
      details: {},
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    expect(isSolid(updateButton())).toBe(true);
    expect(screen.getByTestId('reviewBehind')).toBeInTheDocument();
  });

  it('lists the new validation errors, each with a link to what it is about', () => {
    state.check = refused({
      code: 'changeset-invalid',
      message: 'invalid',
      details: {
        errors: [
          "Card 'tst_2': has no owner",
          "Resource 'tst/workflows/simple' has no initial state",
          'Something else',
        ],
      },
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    const alert = screen.getByTestId('mergeBlocked');
    expect(alert).toHaveTextContent(
      'Merge is not available: 3 new validation errors.',
    );
    // A card leads with its title, as the page names cards.
    expect(within(alert).getAllByRole('listitem')[0]).toHaveTextContent(
      /^Card tst_2: has no owner Go to card$/,
    );
    expect(
      within(alert).getByRole('link', { name: merge.blocked.goToCard }),
    ).toHaveAttribute('href', '/projects/TST/changesets/cs000001/cards/tst_2');
    expect(
      within(alert).getByRole('link', { name: merge.blocked.goToResource }),
    ).toHaveAttribute(
      'href',
      '/projects/TST/changesets/cs000001/configuration/tst/workflows/simple',
    );
    expect(within(alert).getAllByRole('link')).toHaveLength(2);
  });

  it('opens the failing logic program from the alert', () => {
    state.check = refused({
      code: 'changeset-logic-failed',
      message: 'logic',
      details: {
        errors: [
          "Parsing failed when processing program 'tst/calculations/count' with errors: x",
        ],
      },
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    const alert = screen.getByTestId('mergeBlocked');
    expect(alert).toHaveTextContent(merge.blocked.logic);
    fireEvent.click(
      within(alert).getByRole('button', {
        name: merge.blocked.viewLogicProgram,
      }),
    );
    const dialog = screen.getByRole('dialog', { name: t.logicProgram });
    expect(dialog).toHaveTextContent('program of tst/calculations/count');
  });

  it('offers no logic program when the error names none', () => {
    state.check = refused({
      code: 'changeset-logic-failed',
      message: 'logic',
      details: { errors: ['No total answer'] },
    });
    renderHeader();
    expect(screen.getByTestId('mergeBlocked')).toHaveTextContent(
      'No total answer',
    );
    expect(
      screen.queryByRole('button', { name: merge.blocked.viewLogicProgram }),
    ).toBeNull();
  });

  it('says when someone else is merging or discarding the changeset', () => {
    state.check = refused({
      code: 'changeset-busy',
      message: 'busy',
      details: { doing: 'merge' },
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    expect(screen.getByTestId('mergeBlocked')).toHaveTextContent(
      merge.blocked.busy.merge,
    );
  });

  it('says when an update holds the changeset before the changeset does', () => {
    state.check = refused({
      code: 'changeset-busy',
      message: 'busy',
      details: { doing: 'update' },
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    expect(screen.getByTestId('mergeBlocked')).toHaveTextContent(
      merge.blocked.busy.update,
    );
  });

  it('leaves an update that runs to the alert of the update', () => {
    state.check = refused({
      code: 'changeset-busy',
      message: 'busy',
      details: { doing: 'update' },
    });
    renderHeader(changeSetInfo({ updating: true }));
    expect(mergeButton()).toBeDisabled();
    expect(screen.getByTestId('discardChangesetButton')).toBeDisabled();
    expect(screen.getByTestId('reviewUpdating')).toBeInTheDocument();
    expect(screen.queryByTestId('mergeBlocked')).toBeNull();
  });

  it('leaves changes not made through Cyberismo to their own alert', () => {
    state.check = refused({
      code: 'changeset-unrecorded',
      message: 'unrecorded',
      details: { dirty: true, files: ['a.adoc'], commits: [] },
    });
    const changes = changeList();
    changes.unrecordedEdits = { dirty: true, files: ['a.adoc'], commits: [] };
    renderHeader(changeSetInfo(), changes);
    expect(mergeButton()).toBeDisabled();
    expect(screen.getByTestId('unrecordedEdits')).toBeInTheDocument();
    expect(screen.queryByTestId('mergeBlocked')).toBeNull();
  });

  it('names the files of the project that were edited by hand', () => {
    state.check = refused({
      code: 'project-uncommitted',
      message: 'uncommitted',
      details: { files: ['cardRoot/tst_9/index.adoc'] },
    });
    renderHeader();
    expect(mergeButton()).toBeDisabled();
    const alert = screen.getByTestId('mergeBlocked');
    expect(alert).toHaveTextContent(merge.blocked.projectEdited);
    expect(alert).toHaveTextContent('cardRoot/tst_9/index.adoc');
  });
});

describe('the merge dialog', () => {
  const openDialog = () => {
    fireEvent.click(mergeButton());
    return screen.getByRole('dialog', { name: merge.title });
  };

  it('counts what goes in and warns of the cards not reviewed', () => {
    renderHeader();
    const dialog = openDialog();
    expect(dialog).toHaveTextContent(
      'The 7 changes of Explain changesets go into Test project in one step: 3 cards and 1 configuration change.',
    );
    expect(dialog).toHaveTextContent(merge.history);
    expect(within(dialog).getByTestId('mergeNotReviewed')).toHaveTextContent(
      '2 cards are not reviewed. You can merge them anyway.',
    );
    expect(within(dialog).queryByTestId('mergePolicyChecks')).toBeNull();
  });

  it('warns of policy checks that newly fail, which do not stop the merge', () => {
    state.check = mergeable({
      warnings: [{ card: 'tst_3', category: 'c', title: 'Has an owner' }],
    });
    renderHeader();
    expect(mergeButton()).toBeEnabled();
    const dialog = openDialog();
    const warning = within(dialog).getByTestId('mergePolicyChecks');
    expect(warning).toHaveTextContent(
      '1 policy check fails that passes in the project.',
    );
    expect(warning).toHaveTextContent('Card tst_3: Has an owner');
  });

  it('merges, goes back to the project and tells what went in', async () => {
    const { store } = renderHeader();
    const dialog = openDialog();
    fireEvent.click(
      within(dialog).getByRole('button', { name: merge.confirm }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/cards/tst_2',
      ),
    );
    expect(api.mergeChangeSet).toHaveBeenCalledWith('cs000001', 'TST');
    const [notification] = store.getState().notifications.notifications;
    expect(notification).toMatchObject({
      type: 'success',
      message:
        'Merged Explain changesets into the project: 7 changes by 2 authors.',
      links: [
        {
          label: merge.showHistory,
          href: '/projects/TST/changesets/cs000001/review',
        },
      ],
    });
  });

  it('stays open while the merge runs', async () => {
    api.mergeChangeSet.mockReturnValue(new Promise(() => {}));
    renderHeader();
    const dialog = openDialog();
    const confirm = within(dialog).getByRole('button', {
      name: merge.confirm,
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(within(dialog).getByRole('button', { name: t.cancel }));
    expect(screen.getByRole('dialog', { name: merge.title })).toBe(dialog);
    expect(confirm).toBeDisabled();
  });

  it('stays and tells why when the merge is refused', async () => {
    api.mergeChangeSet.mockRejectedValue(new Error('the project moved on'));
    const { store } = renderHeader();
    fireEvent.click(
      within(openDialog()).getByRole('button', { name: merge.confirm }),
    );
    await waitFor(() =>
      expect(store.getState().notifications.notifications).toHaveLength(1),
    );
    expect(store.getState().notifications.notifications[0]).toMatchObject({
      type: 'error',
      message: 'Could not merge the changeset: the project moved on',
    });
    // The page reads the check again, which names the cause.
    expect(api.revalidateChangeSetSummary).toHaveBeenCalledWith(
      'TST',
      'cs000001',
    );
    expect(screen.queryByTestId('where')).toBeNull();
  });
});

describe('the discard dialog', () => {
  it('discards only after the acknowledgement, and goes back to the project', async () => {
    const { store } = renderHeader();
    fireEvent.click(screen.getByTestId('discardChangesetButton'));
    const dialog = screen.getByRole('dialog', { name: discard.title });
    expect(dialog).toHaveTextContent(
      'All 7 changes of Explain changesets are lost. The project does not change. This cannot be undone in the app.',
    );
    const confirm = within(dialog).getByRole('button', {
      name: discard.confirm,
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(
      within(dialog).getByRole('checkbox', {
        name: 'I acknowledge I want to discard 7 changes',
      }),
    );
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        '/projects/TST/cards/tst_2',
      ),
    );
    expect(api.discardChangeSet).toHaveBeenCalledWith('cs000001', 'TST');
    expect(store.getState().notifications.notifications[0]).toMatchObject({
      type: 'info',
      message: 'Discarded Explain changesets. Edits go to the project again.',
    });
  });
});

describe('a discard that fails', () => {
  it('stays on the page and tells why', async () => {
    api.discardChangeSet.mockRejectedValue(new Error('the disk is full'));
    const { store } = renderHeader();
    fireEvent.click(screen.getByTestId('discardChangesetButton'));
    const dialog = screen.getByRole('dialog', { name: discard.title });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    const confirm = within(dialog).getByRole('button', {
      name: discard.confirm,
    });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(store.getState().notifications.notifications).toHaveLength(1),
    );
    expect(store.getState().notifications.notifications[0]).toMatchObject({
      type: 'error',
      message: 'Could not discard the changeset: the disk is full',
    });
    expect(screen.queryByTestId('where')).toBeNull();
    // The dialog can be confirmed again.
    await waitFor(() => expect(confirm).toBeEnabled());
  });
});

describe('a merged changeset', () => {
  it('says when it was merged and has no actions', () => {
    renderHeader(
      changeSetInfo({
        status: 'merged',
        active: false,
        merged: { at: '2026-12-04T10:42:00.000Z', by: ann, commit: 'm1' },
      }),
    );
    expect(screen.getByTestId('reviewMerged')).toHaveTextContent(
      /^Merged into the project on .+ at .+ by Ann Example\./,
    );
    expect(screen.queryByTestId('mergeChangesetButton')).toBeNull();
    expect(screen.queryByTestId('updateChangesetButton')).toBeNull();
    expect(screen.queryByTestId('discardChangesetButton')).toBeNull();
  });
});
