// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import {
  configure,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { Modal, ModalDialog } from '@mui/joy';
import type { StopQuestion } from '@cyberismo/model';
import { UpdateStop } from '@/components/changeset/UpdateStop';
import t from '@/locales/en/translation.json';
import { ann, op, question } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const stop = t.changeset.update.stop;

const lookups = {
  titleOf: (key: string) => (key === 'tst_33' ? 'Query language' : key),
  fieldLabel: (name: string) => (name === 'owner' ? 'Owner' : name),
  stateCategory: (state: string) =>
    state === 'Approved' ? 'closed' : 'initial',
};

function renderStop(of: StopQuestion) {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  render(
    <Modal open>
      <ModalDialog>
        <UpdateStop
          question={of}
          lookups={lookups}
          busy={false}
          onChoose={onChoose}
          onCancel={onCancel}
        />
      </ModalDialog>
    </Modal>,
  );
  const dialog = screen.getByRole('dialog');
  const button = (name: string | RegExp) =>
    within(dialog).queryByRole('button', { name });
  return { dialog, button, onChoose, onCancel };
}

const card = { key: 'tst_4', title: 'Using the app' };
const colleague = {
  sha: 'abc',
  author: 'Colleague',
  at: '2026-12-04T09:20:00.000Z',
};

describe('the stop dialog', () => {
  it('shows the states and who moved the card when the project transitioned it', () => {
    const { dialog, button, onChoose } = renderStop(
      question('transitioned:card:tst_4', {
        ops: [
          { ...op('edit'), summary: 'Edit content', card },
          { ...op('owner'), summary: 'Set Owner to Ann', card },
        ],
        details: {
          state: { base: 'Draft', mine: 'Draft', project: 'Approved' },
        },
        project: { before: null, after: null, commits: [colleague] },
        position: { step: 34, steps: 120 },
      }),
    );
    expect(
      within(dialog).getByRole('heading', {
        name: 'Decide on change 34 of 120',
      }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'Update paused at change 34 of 120 for your decision',
    );
    expect(dialog).toHaveTextContent('86 changes after this one');
    // The change, who made it and when.
    expect(dialog).toHaveTextContent('Edit content');
    expect(dialog).toHaveTextContent('in Using the app');
    // The date is in the language of the app.
    expect(dialog).toHaveTextContent(`${ann.name}, 3 Dec at`);
    // The reason, with the states and who changed it.
    expect(dialog).toHaveTextContent(stop.transitioned.headline);
    expect(
      within(dialog).getByRole('group', { name: 'From Draft to Approved' }),
    ).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Changed in the project by Colleague');
    // The choice covers the later change to the card.
    expect(dialog).toHaveTextContent(
      'Your choice also covers the 1 later change to this card: Set Owner to Ann in Using the app.',
    );

    fireEvent.click(button(stop.apply)!);
    expect(onChoose).toHaveBeenCalledWith('apply');
    fireEvent.click(button(stop.skip)!);
    expect(onChoose).toHaveBeenCalledWith('skip');
  });

  it('shows the value of each side when the project changed the same field', () => {
    const { dialog, button } = renderStop(
      question('changed-in-project:card:tst_4:field:owner', {
        reason: 'changed-in-project',
        details: {
          field: {
            name: 'owner',
            base: null,
            mine: 'Ann Example',
            project: 'Colleague',
          },
        },
      }),
    );
    expect(dialog).toHaveTextContent(stop.changedInProject.field);
    const table = within(dialog).getByTestId('stopValues');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((each) => each.textContent);
    expect(headers).toEqual([
      'Field',
      stop.changedInProject.base,
      stop.changedInProject.mine,
      stop.changedInProject.project,
    ]);
    const row = within(table).getByRole('row', { name: /Owner/ });
    expect(row).toHaveTextContent('OwnerEmptyAnn ExampleColleague');
    expect(button(stop.apply)).toBeEnabled();
  });

  it('shows the lines that both sides changed in the content', () => {
    const { dialog } = renderStop(
      question('changed-in-project:card:tst_4:content', {
        reason: 'changed-in-project',
        details: {
          content: [
            { base: ['old line'], mine: ['my line'], project: ['their line'] },
          ],
        },
      }),
    );
    expect(dialog).toHaveTextContent(stop.changedInProject.content);
    const table = within(dialog).getByTestId('stopValues');
    expect(table).toHaveTextContent('old line');
    expect(table).toHaveTextContent('my line');
    expect(table).toHaveTextContent('their line');
  });

  it('disables apply and says why when something refuses it', () => {
    const { dialog, button } = renderStop(
      question('changed-in-project:card:tst_4:field:owner', {
        reason: 'changed-in-project',
        canApply: false,
        choices: ['skip'],
        refusedBy: 'Owner must be a person',
      }),
    );
    expect(button(stop.apply)).toBeDisabled();
    expect(within(dialog).getByTestId('applyRefused')).toHaveTextContent(
      'Apply is not available: Owner must be a person',
    );
  });

  it('offers only skip, with its dependents listed, when a card is missing', () => {
    const aggregates = { key: 'tst_90', title: 'Aggregates' };
    const { dialog, button, onChoose } = renderStop(
      question('missing:card:tst_33', {
        reason: 'missing',
        // The backend may offer apply; a missing card never has it.
        choices: ['apply', 'skip'],
        canApply: true,
        ops: [
          {
            ...op('create'),
            kind: 'cards.create',
            summary: 'Create card Aggregates',
            card: { key: 'tst_33', title: 'Query language' },
          },
        ],
        dependents: [
          { ...op('d1'), summary: 'Edit content', card: aggregates },
          { ...op('d2'), summary: 'Edit content', card: aggregates },
          { ...op('d3'), summary: 'Edit content', card: aggregates },
          { ...op('d4'), summary: 'Add link', card: aggregates },
        ],
        details: {
          missing: {
            card: 'tst_33',
            title: 'Query language',
            removed: colleague,
          },
        },
      }),
    );
    expect(dialog).toHaveTextContent(stop.missing.parent);
    expect(dialog).toHaveTextContent(
      'Colleague deleted Query language tst_33 on 4 Dec at',
    );
    const dependents = within(dialog).getByTestId('stopDependents');
    expect(dependents).toHaveTextContent('4 later changes depend on this one');
    expect(dependents).toHaveTextContent(
      'Edit content in Aggregates (3 changes)',
    );
    expect(dependents).toHaveTextContent('Add link in Aggregates');
    expect(button(stop.apply)).toBeNull();
    fireEvent.click(button('Skip this and 4 dependent changes')!);
    expect(onChoose).toHaveBeenCalledWith('skip');
  });

  it('counts the later changes to a missing card with its dependents', () => {
    const { dialog, button } = renderStop(
      question('missing:card:tst_4', {
        reason: 'missing',
        choices: ['skip'],
        canApply: false,
        ops: [
          { ...op('edit'), summary: 'Edit content', card },
          { ...op('link'), summary: 'Add link', card },
        ],
        dependents: [{ ...op('d1'), summary: 'Edit content', card }],
        details: { missing: { card: 'tst_4', title: card.title } },
      }),
    );
    // One list and one count: the choice skips them all.
    const dependents = within(dialog).getByTestId('stopDependents');
    expect(dependents).toHaveTextContent('2 later changes depend on this one');
    expect(dependents).toHaveTextContent('Add link in Using the app');
    expect(dialog).not.toHaveTextContent('Your choice also covers');
    expect(button('Skip this and 2 dependent changes')).not.toBeNull();
  });

  it('says what the rule says, and offers no apply, when a rule refuses the change', () => {
    const { dialog, button, onCancel } = renderStop(
      question('not-allowed:op:t1', {
        reason: 'not-allowed',
        choices: ['skip'],
        canApply: false,
        refusedBy: 'Only a reviewer can approve',
        ops: [
          {
            ...op('t1'),
            kind: 'cards.transition',
            summary: 'Transition Approve',
            card,
          },
        ],
        details: {
          transition: { name: 'Approve', from: 'Draft', to: 'Approved' },
        },
      }),
    );
    expect(dialog).toHaveTextContent(stop.notAllowed.headline);
    expect(dialog).toHaveTextContent(
      'Message of the rule: Only a reviewer can approve',
    );
    expect(
      within(dialog).getByRole('group', { name: 'From Draft to Approved' }),
    ).toBeInTheDocument();
    expect(button(stop.apply)).toBeNull();
    expect(button(stop.skip)).toBeEnabled();
    fireEvent.click(button(stop.cancel)!);
    expect(onCancel).toHaveBeenCalled();
  });

  it('shows the message of the backend for another reason', () => {
    const { dialog, button } = renderStop(
      question('key-taken:op:k1', {
        reason: 'key-taken',
        choices: ['skip'],
        canApply: false,
        message: 'The key tst_9 is taken in the project',
      }),
    );
    expect(dialog).toHaveTextContent('The key tst_9 is taken in the project');
    expect(button(stop.apply)).toBeNull();
  });
});
