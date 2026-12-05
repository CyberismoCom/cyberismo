// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import type {
  CardChange,
  CardDiff,
  ChangeList,
  ChangeSetInfo,
  OpSummary,
  StopQuestion,
  UpdateResult,
} from '@cyberismo/model';
import {
  cardDiffLines,
  changeListLines,
  changeSetLine,
  mergeLines,
  revertPlanLines,
  updateResultLines,
} from '../src/changeset-lines.js';

const ann = { kind: 'user', id: 'ann', name: 'Ann' } as const;
const AT = '2026-01-01T00:00:00.000Z';

const op = (summary: string, over: Partial<OpSummary> = {}): OpSummary => ({
  op: `op-${summary}`,
  step: 'step',
  commit: 'c0ffee',
  kind: 'cards.edit',
  summary,
  actor: ann,
  at: AT,
  ...over,
});

const question = (over: Partial<StopQuestion>): StopQuestion => ({
  id: 'transitioned:card:t_a',
  reason: 'transitioned',
  card: 't_a',
  ops: [op('Add label urgent', { card: { key: 't_a', title: 'Alpha' } })],
  dependents: [],
  project: { before: null, after: null },
  details: {},
  choices: ['apply', 'skip'],
  canApply: true,
  position: { step: 2, steps: 5 },
  message: 'The project moved card "Alpha" (t_a) from Open to Done',
  ...over,
});

const change = (over: Partial<CardChange> = {}): CardChange => ({
  key: 't_a',
  kind: 'modified',
  title: 'Alpha',
  path: 'cardRoot/t_a',
  fields: [],
  contentChanged: false,
  reordered: false,
  links: { added: [], removed: [] },
  attachments: { added: [], removed: [], changed: [] },
  ops: [],
  fingerprint: 'f1',
  reviewed: false,
  review: 'not-reviewed',
  stateChangedInProject: false,
  notices: [],
  ...over,
});

const info = (over: Partial<ChangeSetInfo> = {}): ChangeSetInfo => ({
  id: 'abcd1234',
  title: 'Work',
  owner: ann,
  created: AT,
  branch: 'cyberismo/changesets/abcd1234',
  base: 'b',
  status: 'active',
  active: false,
  behind: false,
  updating: false,
  reviewProgress: { reviewed: 1, cards: 3 },
  ...over,
});

const update = { command: 'cyberismo changeset update abcd1234' };

describe('updateResultLines', () => {
  it('shows each question with its details, position and answers', () => {
    const stopped: UpdateResult = {
      status: 'stopped',
      progress: { steps: 5, ops: 7 },
      questions: [
        question({
          details: {
            state: { base: 'Open', mine: 'Open', project: 'Done' },
          },
          project: {
            before: null,
            after: null,
            commits: [{ sha: 'abc', author: 'Bob', at: AT }],
          },
          dependents: [
            op('Edit content', {
              actor: { ...ann, agent: { name: 'Helper' } },
              card: { key: 't_b', title: 'Beta' },
            }),
          ],
        }),
        question({
          id: 'changed-in-project:card:t_c:field:owner',
          reason: 'changed-in-project',
          ops: [op('Set owner to Ann')],
          details: {
            field: { name: 'owner', base: null, mine: 'Ann', project: 'Bob' },
            content: [{ base: ['one'], mine: ['1'], project: ['uno'] }],
          },
          choices: ['skip'],
          canApply: false,
          refusedBy: 'Owner is locked',
          position: { step: 4, steps: 5 },
          message: 'The project also changed owner of t_c',
        }),
      ],
    };

    expect(
      updateResultLines(stopped, 'abcd1234', 'Updated', {
        ...update,
        cancel: `${update.command} --cancel`,
      }),
    ).toEqual([
      'Changeset abcd1234 is as it was: 2 question(s) to answer, in the order of its changes.',
      '',
      'Change 2 of 5: The project moved card "Alpha" (t_a) from Open to Done',
      '  Question: transitioned:card:t_a',
      '  The changes it covers:',
      `    ${AT} Ann: Add label urgent [t_a Alpha]`,
      '  State: Open at the base, Open in the changeset, Done in the project',
      '  Made in the project by:',
      `    ${AT} Bob (abc)`,
      '  Skipping it also skips:',
      `    ${AT} Helper for Ann: Edit content [t_b Beta]`,
      '  Choices: apply, skip',
      '',
      'Change 4 of 5: The project also changed owner of t_c',
      '  Question: changed-in-project:card:t_c:field:owner',
      '  The changes it covers:',
      `    ${AT} Ann: Set owner to Ann`,
      '  Field owner: none at the base, "Ann" in the changeset, "Bob" in the project',
      '  Content changed on both sides:',
      '    At the base:',
      '      | one',
      '    In the changeset:',
      '      | 1',
      '    In the project:',
      '      | uno',
      '  Choices: skip (apply is refused: Owner is locked)',
      '',
      'Answer each question with --apply <question> or --skip <question>, and run it again, for example:',
      '  cyberismo changeset update abcd1234 --apply transitioned:card:t_a',
      'To forget the answers given so far: cyberismo changeset update abcd1234 --cancel',
    ]);
  });

  it('offers only skip when no question can be applied', () => {
    const lines = updateResultLines(
      {
        status: 'stopped',
        progress: { steps: 1, ops: 1 },
        questions: [
          question({
            id: 'missing:card:t_p',
            choices: ['skip'],
            canApply: false,
            details: {
              missing: {
                card: 't_p',
                title: 'Parent',
                removed: { sha: 'abc', author: 'Bob', at: AT },
              },
            },
          }),
        ],
      },
      'abcd1234',
      'Reverted',
      { command: 'cyberismo changeset revert abcd1234 t_a --plan p' },
    );

    expect(lines).toContain(
      `  Missing in the project: card t_p (Parent), removed by Bob at ${AT} in abc`,
    );
    expect(lines).toContain('  Choices: skip');
    expect(lines.slice(-2)).toEqual([
      'Answer each question with --skip <question>, and run it again, for example:',
      '  cyberismo changeset revert abcd1234 t_a --plan p --skip missing:card:t_p',
    ]);
  });

  it('reports what an update did, and the problems it leaves', () => {
    expect(
      updateResultLines(
        {
          status: 'updated',
          base: 'b',
          head: 'h',
          replayed: 3,
          skipped: [],
          alreadyInProject: ['x'],
          notices: [{ kind: 'hooks-diverged', opId: 'o', cards: ['t_a'] }],
          counts: {
            replayed: 3,
            asRecorded: 2,
            alreadyInProject: 1,
            applied: 1,
            skipped: 2,
          },
          problems: { validation: ['bad field'], logic: ['no model'] },
          policyChecks: [{ card: 't_a', category: 'Ready', title: 'Owner' }],
        },
        'abcd1234',
        'Updated changeset abcd1234 with the project',
        update,
      ),
    ).toEqual([
      'Updated changeset abcd1234 with the project',
      'Changes made again: 3 (2 as recorded, 1 applied); 1 already in the project; 2 skipped',
      'A change set off other changes than when it was made: t_a',
      'Validation errors that the project does not have; they stop a merge:',
      '  bad field',
      'Logic errors that the project does not have; they stop a merge:',
      '  no model',
      'Policy checks that fail now and passed before:',
      '  t_a: Ready: Owner',
    ]);
    expect(
      updateResultLines({ status: 'up-to-date' }, 'abcd1234', '', update),
    ).toEqual(['Changeset abcd1234 is up to date with the project']);
  });
});

describe('changeListLines', () => {
  it('lists configuration first, then cards with their review state', () => {
    const list: ChangeList = {
      base: 'b',
      head: 'h',
      behind: true,
      updating: false,
      unrecordedEdits: {
        dirty: true,
        files: ['cardRoot/t_a/index.adoc'],
        commits: ['c1'],
      },
      resources: [
        {
          path: '.cards/local/cardTypes/page.json',
          status: 'M',
          name: 'test/cardTypes/page',
        },
      ],
      settingsChanged: true,
      cards: [
        change({
          review: 'reviewed',
          fields: [{ name: 'owner', before: null, after: 'Ann' }],
          contentChanged: true,
          links: { added: [{ linkType: 'r', cardKey: 't_b' }], removed: [] },
        }),
        change({
          key: 't_n',
          kind: 'created',
          title: 'New',
          review: 'changed-after-review',
          contentChanged: true,
          stateChangedInProject: true,
        }),
      ],
      steps: 3,
      reviewed: 1,
      counts: {
        cards: 2,
        created: 1,
        modified: 1,
        moved: 0,
        deleted: 0,
        reviewed: 1,
        changedAfterReview: 1,
        notReviewed: 0,
        stateChangedInProject: 1,
        configuration: 2,
      },
      notices: [],
    };

    expect(changeListLines('abcd1234', list)).toEqual([
      'Changeset abcd1234: 2 changed card(s) (1 created, 1 modified), 2 configuration change(s); 1 of 2 reviewed',
      'The project changed after the base: update the changeset before merging it',
      'Changes not made through Cyberismo:',
      '  cardRoot/t_a/index.adoc',
      '  commit c1',
      'Configuration:',
      '  M .cards/local/cardTypes/page.json',
      '  M project settings',
      'Cards:',
      ' ✓  modified  t_a  Alpha  (owner, content, links)',
      ' !  created   t_n  New  [transitioned in the project]',
      '(✓ reviewed, ! changed after review)',
    ]);
  });
});

describe('cardDiffLines', () => {
  it('shows the changes of a card, its history and how to review it', () => {
    const diff: CardDiff = {
      change: change({
        kind: 'moved',
        path: 'cardRoot/t_p/c/t_a',
        previousPath: 'cardRoot/t_a',
        parent: { before: 'root', after: 't_p' },
        fields: [{ name: 'title', before: 'Old', after: 'Alpha' }],
        links: {
          added: [{ linkType: 'r', cardKey: 't_b', linkDescription: 'why' }],
          removed: [{ linkType: 'r', cardKey: 't_c' }],
        },
        attachments: { added: ['a.png'], removed: ['b.png'], changed: [] },
      }),
      before: null,
      after: null,
      content: [
        ...['1', '2', '3', '4', '5'].map((text) => ({
          kind: 'same' as const,
          text,
        })),
        { kind: 'removed', text: 'six' },
        { kind: 'added', text: '6' },
        ...['7', '8', '9', '10'].map((text) => ({
          kind: 'same' as const,
          text,
        })),
      ],
      attachments: [],
      history: [
        { kind: 'op', op: op('Move t_a') },
        { kind: 'reviewed', at: AT, by: ann },
        { kind: 'review-lapsed', at: AT, cause: 'change' },
      ],
    };

    expect(cardDiffLines('abcd1234', diff)).toEqual([
      'moved t_a Alpha',
      'Path: cardRoot/t_p/c/t_a (was cardRoot/t_a)',
      'Review: not reviewed',
      'Fingerprint: f1',
      'Fields:',
      '  title: "Old" -> "Alpha"',
      'Parent: root -> t_p',
      'Links:',
      '  + r t_b "why"',
      '  - r t_c',
      'Attachments:',
      '  + a.png',
      '  - b.png',
      'Content:',
      '  ...',
      '    4',
      '    5',
      '  - six',
      '  + 6',
      '    7',
      '    8',
      '  ...',
      'History:',
      `  ${AT} Ann: Move t_a`,
      `  ${AT} Ann: marked reviewed`,
      `  ${AT} review mark lapsed: the card changed after review`,
      'To mark it reviewed as shown: cyberismo changeset review abcd1234 t_a f1',
    ]);
  });
});

describe('the other changeset output', () => {
  it('lists a changeset with its state', () => {
    expect(changeSetLine(info({ active: true }))).toBe(
      '* abcd1234  Work  (1 of 3 reviewed)',
    );
    expect(
      changeSetLine(
        info({
          status: 'merged',
          behind: true,
          updating: true,
          unrecordedEdits: { dirty: true, files: [], commits: [] },
          recoveredEdits: {
            ref: 'refs/cyberismo/changesets/abcd1234/recovered',
            commit: 'c0ffee',
            at: AT,
            files: ['cardRoot/t_a/index.adoc'],
          },
        }),
      ),
    ).toBe(
      '  abcd1234  Work  (merged, 1 of 3 reviewed, behind the project, updating, has changes not made through Cyberismo, edits saved under refs/cyberismo/changesets/abcd1234/recovered when an update or revert stopped)',
    );
  });

  it('shows a revert plan and how to go on with it', () => {
    expect(
      revertPlanLines('abcd1234', 't_a', {
        planId: 'p1',
        drop: [op('Create t_a', { card: { key: 't_a', title: 'Alpha' } })],
        dependents: [op('Create t_b')],
        collateral: ['t_c'],
      }),
    ).toEqual([
      'Reverting t_a drops these changes:',
      `  ${AT} Ann: Create t_a [t_a Alpha]`,
      'and these later changes that build on them:',
      `  ${AT} Ann: Create t_b`,
      'It also undoes their changes to: t_c',
      'To revert it as planned:',
      '  cyberismo changeset revert abcd1234 t_a --plan p1',
    ]);
  });

  it('reports a merge, with the cards not reviewed and the warnings', () => {
    expect(
      mergeLines(
        'abcd1234',
        {
          commit: 'h',
          cards: { updated: ['t_a', 't_b'], removed: ['t_c'] },
          warnings: [{ card: 't_a', category: 'Ready', title: 'Owner' }],
        },
        { reviewed: 1, cards: 3 },
      ),
    ).toEqual([
      'Merged changeset abcd1234 into the project at h: 2 card(s) updated, 1 removed',
      '2 of 3 changed card(s) were not reviewed',
      'Policy checks that fail with the changeset and not without it:',
      '  t_a: Ready: Owner',
    ]);
  });
});
