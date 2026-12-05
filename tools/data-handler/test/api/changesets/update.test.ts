// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { writeFileSync } from 'node:fs';
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ChangeSetLifecycleEvent,
  StopQuestion,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSets } from '../../../src/api/changesets/change-sets.js';
import { Cards } from '../../../src/api/cards.js';
import {
  localFolder,
  type LocalFolderOptions,
} from '../../../src/api/directory/local-folder.js';
import type { Workspace } from '../../../src/api/workspace.js';
import { ChangeSetStore } from '../../../src/infra/changesets/store.js';
import { clingoLogicBackend } from '../../../src/infra/logic/clingo-backend.js';
import {
  LogicNonTotalError,
  type LogicBackendFactory,
} from '../../../src/infra/logic/logic-backend.js';
import { GitHistory } from '../../../src/infra/git/git-history.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { GitRepository } from '../../../src/infra/git/git-repository.js';
import { GitSync } from '../../../src/infra/git/git-sync.js';
import {
  CardNotFoundError,
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
} from '../../../src/shared/exceptions/index.js';
import type { ProjectSpec } from '../../helpers/project-builder.js';
import {
  ann,
  annsAgent,
  commitAll,
  demo as demoOf,
  git,
  identity,
  removeTempDirs,
  stepOnOlderSchema,
  tempDir,
  type Demo as SharedDemo,
} from './setup.js';

const OWNER = 'demo/fieldTypes/owner';
const NOTE = 'demo/fieldTypes/note';
const RELATES = 'demo/linkTypes/relates';
const SINGLE = 'demo/templates/single';

// Rules that depend on what the project does, so that a change the
// changeset made is refused, or set off differently, after an update.
const RULES = [
  // A refuses an owner while it is in review
  `editingFieldDenied(C, "${OWNER}", "Owner is locked in review") :- field(C, "title", "A"), field(C, "workflowState", "Review").`,
  // B cannot start while A is in review
  `transitionDenied(C, "Start", "B waits for A") :- field(C, "title", "B"), field(X, "title", "A"), field(X, "workflowState", "Review").`,
  // Starting B closes C while C is open
  `onTransitionExecuteTransition(X, "Start", Y, "Close") :- field(X, "title", "B"), field(Y, "title", "C"), field(Y, "workflowState", "Open").`,
  // D fails a check while A is in review
  `policyCheckFailure(C, "Readiness", "A is open", "A moved on") :- field(C, "title", "D"), field(X, "title", "A"), field(X, "workflowState", "Review").`,
  // B always fails a check, before an update and after it
  `policyCheckFailure(C, "Naming", "B is a stub", "Always") :- field(C, "title", "B").`,
  // No owner may be 'Forbidden'
  `:- field(_, "${OWNER}", "Forbidden").`,
].join('\n');

const PROJECT: ProjectSpec = {
  workflows: [
    {
      name: 'flow',
      states: [
        { name: 'Open', category: 'initial' },
        { name: 'Review', category: 'active' },
        { name: 'Done', category: 'closed' },
      ],
      transitions: [
        { name: 'Create', fromState: [], toState: 'Open' },
        { name: 'Start', fromState: ['Open'], toState: 'Review' },
        { name: 'Reopen', fromState: ['Review', 'Done'], toState: 'Open' },
        { name: 'Close', fromState: ['*'], toState: 'Done' },
      ],
    },
  ],
  fieldTypes: [
    { name: 'owner', dataType: 'shortText' },
    { name: 'note', dataType: 'shortText' },
  ],
  cardTypes: [
    { name: 'page', customFields: [{ name: 'owner' }, { name: 'note' }] },
  ],
  linkTypes: [{ name: 'relates' }],
  cards: [
    { title: 'A', content: 'one\ntwo\nthree\nfour\nfive\n' },
    { title: 'B' },
    { title: 'C', children: [{ title: 'D' }] },
  ],
  templates: [{ name: 'single', cards: [{ title: 'one' }] }],
  calculations: { rules: RULES },
};

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await removeTempDirs();
});

interface Demo extends SharedDemo {
  /** What an update that does not move the branch leaves as it was. */
  state(): Promise<unknown>;
}

async function demo(options: LocalFolderOptions = {}): Promise<Demo> {
  const shared = await demoOf(PROJECT, options);
  const { cs, id, store } = shared;
  return {
    ...shared,
    state: async () => {
      const stepDir = join(store.journal(id).dir, 'steps');
      const files = await readdir(stepDir).catch(() => []);
      return {
        branch: await new GitRepository(cs.path).currentBranch(),
        head: await new GitHistory(cs.path).headCommit(),
        tree: (await git(cs.path, 'rev-parse', 'HEAD^{tree}')).trim(),
        dirty: await git(cs.path, 'status', '--porcelain'),
        steps: await Promise.all(
          files.sort().map((file) => readFile(join(stepDir, file), 'utf-8')),
        ),
        record: await store.record(id),
      };
    },
  };
}

// The content and metadata of a card, as a handle sees it.
async function cardOf(
  ws: Workspace,
  key: string,
): Promise<Record<string, unknown>> {
  const card = await ws.cards.details(key);
  return { content: card.content, ...card.metadata };
}

function stopped(result: UpdateResult): StopQuestion[] {
  if (result.status !== 'stopped') {
    throw new Error(`Expected a stop, got ${JSON.stringify(result)}`);
  }
  return result.questions;
}

describe('updating a changeset', { timeout: 120_000 }, () => {
  it('replays changes to different fields of a card on both sides', async () => {
    const { main, cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    const onto = await inProject((ws) => ws.cards.editField(keys.A, NOTE, 'x'));

    const result = await changeSets.update(id);

    expect(result).toMatchObject({
      status: 'updated',
      base: onto,
      replayed: 1,
      counts: {
        replayed: 1,
        asRecorded: 1,
        alreadyInProject: 0,
        applied: 0,
        skipped: 0,
      },
      skipped: [],
      problems: { validation: [], logic: [] },
      policyChecks: [],
    });
    expect(await cardOf(cs, keys.A)).toMatchObject({
      [OWNER]: 'Ann',
      [NOTE]: 'x',
    });
    expect(await changeSets.get(id)).toMatchObject({
      base: onto,
      behind: false,
      updating: false,
    });
    expect((await cardOf(main, keys.A))[OWNER]).toBeFalsy();
    expect(await changeSets.update(id)).toEqual({ status: 'up-to-date' });
  });

  it('asks about a field both sides changed, and applies the change when told', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    const [step] = await steps();
    const onto = await inProject((ws) =>
      ws.cards.editField(keys.A, OWNER, 'Bob'),
    );

    const [question, ...others] = stopped(await changeSets.update(id));

    const slot = `card:${keys.A}:field:${OWNER}`;
    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `changed-in-project:${slot}`,
      reason: 'changed-in-project',
      card: keys.A,
      slot,
      ops: [
        {
          op: step.ops[0].id,
          step: step.id,
          kind: 'cards.editField',
          card: { key: keys.A, title: 'A' },
          summary: 'Set owner to Ann',
          actor: annsAgent,
          at: step.at,
        },
      ],
      dependents: [],
      project: {
        before: null,
        after: '"Bob"',
        commits: [{ sha: onto, author: 'Test' }],
      },
      mine: '"Ann"',
      details: {
        field: { name: OWNER, base: null, mine: 'Ann', project: 'Bob' },
      },
      choices: ['apply', 'skip'],
      canApply: true,
      position: { step: 1, steps: 1 },
    });
    expect(question.message).toContain('owner');

    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'apply' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      counts: { replayed: 1, applied: 1, asRecorded: 0 },
    });
    expect((await cardOf(cs, keys.A))[OWNER]).toBe('Ann');
  });

  it('shows the lines of the content that both sides changed', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'one\nTWO\nthree\nfour\nfive\nsix\n');
    await inProject((ws) =>
      ws.cards.edit(keys.A, 'zero\none\nDos\nthree\nfour\nfive\n'),
    );

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `changed-in-project:card:${keys.A}:content`,
      details: {
        content: [{ base: ['two'], mine: ['TWO'], project: ['Dos'] }],
      },
    });
  });

  it('asks once about a card the project transitioned, for all its changes', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.editField(keys.A, NOTE, 'n');
    await cs.cards.addLabel(keys.A, 'later');
    await cs.cards.edit(keys.A, 'Mine\n');
    const ops = (await steps()).map((step) => step.ops[0].id);
    const onto = await inProject((ws) => ws.cards.transition(keys.A, 'Start'));
    const before = await changeSets.get(id);

    const questions = stopped(await changeSets.update(id));

    const [transitioned, ...others] = questions;
    expect(transitioned).toMatchObject({
      id: `transitioned:card:${keys.A}`,
      reason: 'transitioned',
      card: keys.A,
      details: { state: { base: 'Open', mine: 'Open', project: 'Review' } },
      project: { commits: [{ sha: onto, author: 'Test' }] },
      choices: ['apply', 'skip'],
      canApply: true,
    });
    expect(transitioned.ops.map((op) => op.op)).toEqual(ops);
    // The transition changed no content: only the guardrail asks
    expect(others).toEqual([]);
    expect(await changeSets.get(id)).toEqual(before);

    // Skipping it leaves out every change of the card
    const skipped = await changeSets.update(id, {
      decisions: { [transitioned.id]: 'skip' },
    });
    expect(skipped).toMatchObject({
      status: 'updated',
      replayed: 0,
      counts: { skipped: 3 },
      skipped: ops.map((op) => ({ op, why: 'chosen' })),
    });
    expect(await cardOf(cs, keys.A)).toMatchObject({
      workflowState: 'Review',
      content: 'one\ntwo\nthree\nfour\nfive\n',
    });
  });

  it('applies the changes of a transitioned card when told', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, NOTE, 'n');
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.transition(keys.A, 'Start'));

    const [question] = stopped(await changeSets.update(id));
    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'apply' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      counts: { replayed: 2, applied: 2 },
    });
    expect(await cardOf(cs, keys.A)).toMatchObject({
      workflowState: 'Review',
      [NOTE]: 'n',
      content: 'Mine\n',
    });
  });

  it('asks about a card the project transitioned there and back', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, NOTE, 'n');
    await inProject(async (ws) => {
      await ws.cards.transition(keys.A, 'Start');
      await ws.cards.transition(keys.A, 'Reopen');
    });

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `transitioned:card:${keys.A}`,
      details: { state: { base: 'Open', mine: 'Open', project: 'Open' } },
    });
  });

  it('offers only to skip the changes of a transitioned card that a rule refuses now', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.editField(keys.A, NOTE, 'n');
    await inProject((ws) => ws.cards.transition(keys.A, 'Start'));

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `transitioned:card:${keys.A}`,
      choices: ['skip'],
      canApply: false,
      refusedBy: 'Owner is locked in review',
    });
    expect(question.ops).toHaveLength(2);
    // Apply is not what it was asked: it is asked again
    const again = stopped(
      await changeSets.update(id, { decisions: { [question.id]: 'apply' } }),
    );
    expect(again).toMatchObject([{ id: question.id, choices: ['skip'] }]);
  });

  it('offers only to skip a transition that the workflow does not have from the state the project set', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.transition(keys.A, 'Start');
    await inProject((ws) => ws.cards.transition(keys.A, 'Close'));

    const [question, ...others] = stopped(await changeSets.update(id));

    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `transitioned:card:${keys.A}`,
      choices: ['skip'],
      canApply: false,
      details: { state: { base: 'Open', mine: 'Review', project: 'Done' } },
    });
    expect(question.refusedBy).toContain("from state 'Done' for 'Start'");

    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'skip' },
    });
    expect(result).toMatchObject({ status: 'updated', counts: { skipped: 1 } });
    expect((await cardOf(cs, keys.A)).workflowState).toBe('Done');
  });

  it('asks about a card deleted here while the project added under it', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.remove(keys.C);
    let added = '';
    await inProject(async (ws) => {
      [{ key: added }] = await ws.cards.create(SINGLE, keys.D);
    });

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `changed-in-project:card:${keys.C}:subtree`,
      reason: 'changed-in-project',
      card: keys.C,
      choices: ['apply', 'skip'],
      details: { subtree: { added: [added], removed: [] } },
      message: `The project changed card "C" (${keys.C}) or a card under it`,
    });
  });

  it('offers only to skip a change to a card the project deleted, and skips what builds on it silently', async () => {
    const { cs, id, keys, store, changeSets, inProject, steps } = await demo();
    const [created] = await cs.cards.create(SINGLE, keys.A);
    await cs.cards.edit(created.key, 'Under A\n');
    await cs.cards.editField(keys.B, NOTE, 'unrelated');
    const [create, edit, note] = await steps();
    const onto = await inProject((ws) => ws.cards.remove(keys.A));

    const questions = stopped(await changeSets.update(id));

    expect(questions).toMatchObject([
      {
        id: `missing:card:${keys.A}`,
        reason: 'missing',
        card: keys.A,
        ops: [{ op: create.ops[0].id, kind: 'cards.create' }],
        dependents: [{ op: edit.ops[0].id, kind: 'cards.edit' }],
        details: {
          missing: { card: keys.A, title: 'A', removed: { sha: onto } },
        },
        project: { commits: [{ sha: onto, author: 'Test' }] },
        choices: ['skip'],
        canApply: false,
      },
    ]);

    const result = await changeSets.update(id, {
      decisions: { [questions[0].id]: 'skip' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      replayed: 1,
      skipped: [
        { op: create.ops[0].id, why: 'chosen' },
        { op: edit.ops[0].id, why: 'depends-on', on: create.ops[0].id },
      ],
      counts: { replayed: 1, asRecorded: 1, skipped: 2 },
    });
    expect((await steps()).map((step) => step.id)).toEqual([note.id]);
    const dropped = await store.dropped(id);
    expect(dropped.map((entry) => [entry.op, entry.why])).toEqual([
      [create.ops[0].id, 'chosen'],
      [edit.ops[0].id, 'depends-on'],
    ]);
  });

  it('offers only to skip a link to a card the project deleted', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.addLink(keys.B, keys.D, RELATES);
    await inProject((ws) => ws.cards.remove(keys.C));

    expect(stopped(await changeSets.update(id))).toMatchObject([
      { id: `missing:card:${keys.D}`, choices: ['skip'] },
    ]);
  });

  it('asks one question, skip only, about the changes to a card the project deleted', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.A, NOTE, 'n');
    await cs.cards.transition(keys.A, 'Start');
    const ops = (await steps()).map((step) => step.ops[0].id);
    const onto = await inProject((ws) => ws.cards.remove(keys.A));

    const questions = stopped(await changeSets.update(id));

    expect(questions).toHaveLength(1);
    const [question] = questions;
    expect(question).toMatchObject({
      id: `missing:card:${keys.A}`,
      reason: 'missing',
      card: keys.A,
      choices: ['skip'],
      canApply: false,
      details: {
        missing: {
          card: keys.A,
          title: 'A',
          removed: { sha: onto, author: 'Test' },
        },
      },
    });
    expect(
      [...question.ops, ...question.dependents].map((op) => op.op),
    ).toEqual(ops);
    expect(question.message).toBe(
      `Card "A" (${keys.A}) no longer exists in the project`,
    );

    expect(
      await changeSets.update(id, { decisions: { [question.id]: 'skip' } }),
    ).toMatchObject({ status: 'updated', counts: { skipped: 3 } });
  });

  it('shows and tells what the project changed of labels, links and attachments', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await inProject((ws) =>
      ws.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Base')),
    );
    await changeSets.update(id);
    await cs.cards.addLabel(keys.B, 'x');
    await cs.cards.removeLabel(keys.B, 'x');
    await cs.cards.addLink(keys.B, keys.D, RELATES);
    await cs.cards.removeLink(keys.B, keys.D, RELATES);
    await cs.cards.removeAttachment(keys.A, 'a.txt');
    await inProject(async (ws) => {
      await ws.cards.addLabel(keys.B, 'x');
      await ws.cards.addLink(keys.B, keys.D, RELATES);
      await ws.cards.removeAttachment(keys.A, 'a.txt');
      await ws.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Theirs'));
    });

    const questions = stopped(await changeSets.update(id));

    expect(questions).toMatchObject([
      {
        id: `changed-in-project:card:${keys.B}:label:x`,
        details: {
          label: { name: 'x', base: false, mine: false, project: true },
        },
        message: `The project also added label "x" to card "B" (${keys.B})`,
      },
      {
        id: `changed-in-project:link:${keys.B}|${RELATES}|${keys.D}|`,
        details: {
          link: {
            from: keys.B,
            linkType: RELATES,
            to: keys.D,
            base: false,
            mine: false,
            project: true,
          },
        },
        message: `The project also added the link "relates" from card "B" (${keys.B}) to card "D" (${keys.D})`,
      },
      {
        id: `changed-in-project:card:${keys.A}:attachment:a.txt`,
        details: {
          attachment: {
            name: 'a.txt',
            base: expect.any(String),
            mine: null,
            project: expect.any(String),
          },
        },
        message: `The project also changed attachment "a.txt" of card "A" (${keys.A})`,
      },
    ]);
    const { attachment } = questions[2].details;
    expect(attachment!.base).not.toBe(attachment!.project);
  });

  it('asks about an attachment the project added under the same name, skip only', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Mine'));
    await cs.cards.edit(keys.B, 'Mine\n');
    await inProject((ws) =>
      ws.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Theirs')),
    );

    const [question, ...others] = stopped(await changeSets.update(id));

    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `changed-in-project:card:${keys.A}:attachment:a.txt`,
      reason: 'changed-in-project',
      details: {
        attachment: {
          name: 'a.txt',
          base: null,
          mine: expect.any(String),
          project: expect.any(String),
        },
      },
      choices: ['skip'],
      canApply: false,
      refusedBy: 'Attachment already exists: a.txt',
    });
    expect(
      await changeSets.update(id, { decisions: { [question.id]: 'skip' } }),
    ).toMatchObject({ status: 'updated', counts: { skipped: 1 } });
    expect(
      (await cs.cards.attachment(keys.A, 'a.txt')).fileBuffer.toString(),
    ).toBe('Theirs');
    expect((await cardOf(cs, keys.B)).content).toBe('Mine\n');
  });

  it('applies an attachment the changeset replaced over the one the project changed, when told', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await inProject((ws) =>
      ws.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Base')),
    );
    await changeSets.update(id);
    await cs.cards.removeAttachment(keys.A, 'a.txt');
    await cs.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Mine'));
    await inProject(async (ws) => {
      await ws.cards.removeAttachment(keys.A, 'a.txt');
      await ws.cards.addAttachment(keys.A, 'a.txt', Buffer.from('Theirs'));
    });

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `changed-in-project:card:${keys.A}:attachment:a.txt`,
      choices: ['apply', 'skip'],
      canApply: true,
    });
    expect(
      await changeSets.update(id, { decisions: { [question.id]: 'apply' } }),
    ).toMatchObject({ status: 'updated', counts: { applied: 2 } });
    expect(
      (await cs.cards.attachment(keys.A, 'a.txt')).fileBuffer.toString(),
    ).toBe('Mine');
  });

  it('shows and tells where the project moved a card the changeset moved', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.move(keys.B, keys.C);
    await inProject((ws) => ws.cards.move(keys.B, keys.D));

    const [question, ...others] = stopped(await changeSets.update(id));

    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `changed-in-project:card:${keys.B}:parent`,
      details: {
        parent: { base: {}, mine: { card: keys.C }, project: { card: keys.D } },
      },
      message: `The project also moved card "B" (${keys.B}) under card "D" (${keys.D})`,
    });
  });

  it('shows and tells what the project changed of resources, templates and settings', async () => {
    const { project, cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.create(SINGLE);
    await cs.settings.setName('Mine');
    const cardType = join(project, '.cards/local/cardTypes/page.json');
    await writeFile(
      cardType,
      JSON.stringify({
        ...JSON.parse(await readFile(cardType, 'utf-8')),
        displayName: 'Page',
      }),
    );
    const templateCards = join(project, '.cards/local/templates/single/c');
    const [templateCard] = (await readdir(templateCards)).filter(
      (name) => !name.startsWith('.'),
    );
    await writeFile(
      join(templateCards, templateCard, 'index.adoc'),
      'Changed in the project\n',
    );
    await inProject((ws) => ws.settings.setName('Theirs'));

    const questions = stopped(await changeSets.update(id));

    expect(questions).toMatchObject([
      {
        id: 'changed-in-project:resource:demo/cardTypes/page',
        details: {
          resource: {
            name: 'demo/cardTypes/page',
            base: expect.any(String),
            project: expect.any(String),
          },
        },
        message: 'The project also changed card type "page"',
      },
      {
        id: `changed-in-project:template:${SINGLE}:cards`,
        details: { resource: { name: SINGLE, key: 'cards' } },
        message: 'The project also changed the cards of template "single"',
      },
      {
        id: 'changed-in-project:settings:name',
        details: {
          setting: { name: 'name', mine: 'Mine', project: 'Theirs' },
        },
        message: "The project also changed the project's name",
      },
    ]);
    for (const question of questions) {
      expect(question.message).not.toMatch(/resource:|template:|settings:/);
    }
  });

  it('tells which card a change made again did not find, and who removed it', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.edit(keys.B, 'Mine\n');
    const [step] = await steps();
    const onto = await inProject((ws) => ws.cards.remove(keys.A));
    // The edit fails on a card it does not name, as an action of it may
    vi.spyOn(Cards.prototype, 'edit').mockRejectedValueOnce(
      new CardNotFoundError(keys.A),
    );

    const [question, ...others] = stopped(await changeSets.update(id));

    expect(others).toEqual([]);
    expect(question).toMatchObject({
      id: `missing:op:${step.ops[0].id}`,
      reason: 'missing',
      card: keys.B,
      choices: ['skip'],
      details: {
        missing: {
          card: keys.A,
          title: 'A',
          removed: { sha: onto, author: 'Test' },
        },
      },
      project: { commits: [{ sha: onto }] },
    });
    expect(question.message).toBe(
      `Edit content cannot be made again: Card "A" (${keys.A}) no longer exists in the project`,
    );
  });

  it('names only the project commits that transitioned the card', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, NOTE, 'n');
    await inProject((ws) => ws.cards.editField(keys.A, OWNER, 'Bob'));
    const transitioned = await inProject((ws) =>
      ws.cards.transition(keys.A, 'Start'),
    );
    await inProject((ws) => ws.cards.edit(keys.A, 'Theirs\n'));

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({ id: `transitioned:card:${keys.A}` });
    expect(question.project.commits).toEqual([
      { sha: transitioned, author: 'Test', at: expect.any(String) },
    ]);
  });

  it('offers only to skip a transition that a workflow rule refuses now', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.transition(keys.B, 'Start');
    const [step] = await steps();
    await inProject((ws) => ws.cards.transition(keys.A, 'Start'));

    const [question] = stopped(await changeSets.update(id));

    expect(question).toMatchObject({
      id: `not-allowed:op:${step.ops[0].id}`,
      reason: 'not-allowed',
      card: keys.B,
      choices: ['skip'],
      canApply: false,
      refusedBy: 'B waits for A',
      details: { transition: { name: 'Start', from: 'Open', to: 'Review' } },
      ops: [{ summary: 'Transition Start', card: { key: keys.B, title: 'B' } }],
    });
    expect(question.message).toContain('B waits for A');

    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'skip' },
    });
    expect(result).toMatchObject({ status: 'updated', counts: { skipped: 1 } });
    expect((await cardOf(cs, keys.B)).workflowState).toBe('Open');
  });

  it('offers only to skip a card whose key the project took', async () => {
    const { project, cs, id, changeSets, steps } = await demo();
    const [created] = await cs.cards.create(SINGLE);
    const [step] = await steps();
    // The project has a card with the same key now
    await cp(
      join(cs.path, 'cardRoot', created.key),
      join(project, 'cardRoot', created.key),
      { recursive: true },
    );
    await commitAll(project, 'Same key');

    expect(stopped(await changeSets.update(id))).toMatchObject([
      {
        id: `key-taken:op:${step.ops[0].id}`,
        reason: 'key-taken',
        choices: ['skip'],
      },
    ]);
  });

  it('offers only to skip a step whose result the logic programs refuse', async () => {
    // Clingo refuses nothing when a write commits: this backend refuses the
    // next commit of a write when told to
    const refuse = { next: 0 };
    const logic: LogicBackendFactory = (owner) => {
      const inner = clingoLogicBackend(owner);
      return {
        begin: async () => {
          const tx = await inner.begin();
          return {
            ...tx,
            commit: async (options) => {
              if (!options?.keepNonTotal && refuse.next > 0) {
                refuse.next--;
                await tx.abort();
                throw new LogicNonTotalError('The rules have no answer');
              }
              await tx.commit(options);
            },
          };
        },
        query: (text) => inner.query(text),
        check: (programs) => inner.check(programs),
        exportText: () => inner.exportText(),
        close: () => inner.close(),
      };
    };
    const { cs, id, keys, changeSets, inProject, steps } = await demo({
      logic,
    });
    await cs.atomic(async () => {
      await cs.cards.editField(keys.B, NOTE, 'n');
      await cs.cards.editField(keys.B, OWNER, 'Ann');
    }, 'Edit B');
    const [step] = await steps();
    await inProject(async (ws) => {
      await ws.cards.edit(keys.D, 'Theirs\n');
      await ws.cards.editField(keys.B, NOTE, 'Theirs');
    });
    refuse.next = 1;

    const questions = stopped(await changeSets.update(id));

    // The step did not commit: 'apply' is not offered for the field either,
    // although no rule refused the change itself
    expect(questions).toMatchObject([
      {
        id: `changed-in-project:card:${keys.B}:field:${NOTE}`,
        reason: 'changed-in-project',
        choices: ['skip'],
        canApply: false,
      },
      {
        id: `not-allowed:step:${step.id}`,
        reason: 'not-allowed',
        ops: step.ops.map((op) => ({ op: op.id, step: step.id })),
        choices: ['skip'],
        canApply: false,
        refusedBy: 'The rules have no answer',
      },
    ]);
    expect(questions[1].message).toContain('Edit B');
    refuse.next = 1;
    expect(
      await changeSets.update(id, {
        decisions: Object.fromEntries(
          questions.map((question) => [question.id, 'skip']),
        ),
      }),
    ).toMatchObject({ status: 'updated', counts: { skipped: 2 } });
  });

  it('asks every question of a round at once, in log order', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.B, OWNER, 'Ann');
    await cs.cards.create(SINGLE, keys.A);
    await cs.cards.edit(keys.D, 'Mine\n');
    await inProject(async (ws) => {
      await ws.cards.edit(keys.D, 'Theirs\n');
      await ws.cards.remove(keys.A);
      await ws.cards.editField(keys.B, OWNER, 'Bob');
    });

    const questions = stopped(await changeSets.update(id));

    expect(questions.map((question) => question.id)).toEqual([
      `changed-in-project:card:${keys.B}:field:${OWNER}`,
      `missing:card:${keys.A}`,
      `changed-in-project:card:${keys.D}:content`,
    ]);
    expect(questions.map((question) => question.position)).toEqual([
      { step: 1, steps: 3 },
      { step: 2, steps: 3 },
      { step: 3, steps: 3 },
    ]);
  });

  it('does not ask again for the same project value, and asks again when the project changed it again', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.B, OWNER, 'Ann');
    await cs.cards.create(SINGLE, keys.A);
    await inProject(async (ws) => {
      await ws.cards.remove(keys.A);
      await ws.cards.editField(keys.B, OWNER, 'Bob');
    });
    const [owner, missing] = stopped(await changeSets.update(id));

    // Answered, but the round still has a question
    expect(
      stopped(
        await changeSets.update(id, { decisions: { [owner.id]: 'apply' } }),
      ).map((question) => question.id),
    ).toEqual([missing.id]);
    // The answer is kept for the same project value
    expect(
      stopped(await changeSets.update(id)).map((question) => question.id),
    ).toEqual([missing.id]);

    await inProject((ws) => ws.cards.editField(keys.B, OWNER, 'Carl'));
    expect(
      stopped(await changeSets.update(id)).map((question) => question.id),
    ).toEqual([owner.id, missing.id]);

    // Cancelling forgets the answers
    await changeSets.update(id, { decisions: { [owner.id]: 'apply' } });
    await changeSets.cancelUpdate(id);
    expect(
      stopped(await changeSets.update(id)).map((question) => question.id),
    ).toEqual([owner.id, missing.id]);
  });

  it('still replays an edit of the same card that does not build on a skipped one', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    const [edit, owner] = await steps();
    await inProject((ws) => ws.cards.edit(keys.A, 'Theirs\n'));

    const [question] = stopped(await changeSets.update(id));
    expect(question.ops.map((op) => op.op)).toEqual([edit.ops[0].id]);
    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'skip' },
    });

    expect(result).toMatchObject({
      status: 'updated',
      skipped: [{ op: edit.ops[0].id, why: 'chosen' }],
      counts: { replayed: 1, skipped: 1 },
    });
    expect((await steps()).map((step) => step.id)).toEqual([owner.id]);
    expect(await cardOf(cs, keys.A)).toMatchObject({
      content: 'Theirs\n',
      [OWNER]: 'Ann',
    });
  });

  it('reports a label or link the project added too as already in the project', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.addLabel(keys.B, 'both');
    await cs.cards.addLink(keys.B, keys.D, RELATES);
    const ops = (await steps()).map((step) => step.ops[0].id);
    await inProject(async (ws) => {
      await ws.cards.addLabel(keys.B, 'both');
      await ws.cards.addLink(keys.B, keys.D, RELATES);
    });

    const result = await changeSets.update(id);

    expect(result).toMatchObject({
      status: 'updated',
      replayed: 0,
      alreadyInProject: ops,
      counts: { alreadyInProject: 2, replayed: 0 },
    });
    expect(await steps()).toEqual([]);
  });

  it('notes the hooks of a change that set off something else now', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.transition(keys.B, 'Start');
    const [step] = await steps();
    expect(step.ops[0].observed.updated).toEqual([keys.B, keys.C].sort());
    await inProject((ws) => ws.cards.transition(keys.C, 'Start'));

    const result = await changeSets.update(id);

    expect(result).toMatchObject({
      status: 'updated',
      notices: [
        { kind: 'hooks-diverged', opId: step.ops[0].id, cards: [keys.C] },
      ],
    });
  });

  it('keeps the notices of the last update and its reverts for the review, until the next update replaces them', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.transition(keys.B, 'Start');
    await cs.cards.edit(keys.D, 'Mine\n');
    await cs.cards.edit(keys.C, 'Mine\n');
    const [start] = await steps();
    await inProject((ws) => ws.cards.transition(keys.C, 'Start'));
    const notice = {
      kind: 'hooks-diverged',
      opId: start.ops[0].id,
      cards: [keys.C],
    };
    const questions = stopped(await changeSets.update(id));
    expect(
      await changeSets.update(id, {
        decisions: Object.fromEntries(
          questions.map((question) => [question.id, 'apply']),
        ),
      }),
    ).toMatchObject({ notices: [notice] });

    const noticesOf = async () => {
      const list = await changeSets.changes(id);
      return {
        list: list.notices,
        cards: Object.fromEntries(
          list.cards.map((card) => [card.key, card.notices]),
        ),
      };
    };
    // On the card whose change it was, and on the card it names
    expect(await noticesOf()).toEqual({
      list: [notice],
      cards: { [keys.B]: [notice], [keys.C]: [notice], [keys.D]: [] },
    });
    expect((await changeSets.cardDiff(id, keys.B)).change.notices).toEqual([
      notice,
    ]);

    // A revert of another card keeps them
    const { planId } = await changeSets.revertPlan(id, keys.D);
    await changeSets.revert(id, keys.D, { planId });
    expect(await noticesOf()).toEqual({
      list: [notice],
      cards: { [keys.B]: [notice], [keys.C]: [notice] },
    });

    // The next update replaces them
    await inProject((ws) => ws.cards.edit(keys.A, 'Theirs\n'));
    expect(await changeSets.update(id)).toMatchObject({ notices: [] });
    expect(await noticesOf()).toEqual({
      list: [],
      cards: { [keys.B]: [], [keys.C]: [] },
    });
  });

  it('shows no notice of a change that a revert took away', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.transition(keys.B, 'Start');
    await inProject((ws) => ws.cards.transition(keys.C, 'Start'));
    await changeSets.update(id);
    expect((await changeSets.changes(id)).notices).toHaveLength(1);

    const { planId } = await changeSets.revertPlan(id, keys.B);
    await changeSets.revert(id, keys.B, { planId });

    expect(await changeSets.changes(id)).toMatchObject({
      cards: [],
      notices: [],
    });
  });

  it('reports the policy checks that fail after the update and passed before', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.D, 'Mine\n');
    await inProject((ws) => ws.cards.transition(keys.A, 'Start'));

    // Not B's check, which failed before as well
    expect(await changeSets.update(id)).toMatchObject({
      status: 'updated',
      policyChecks: [
        { card: keys.D, category: 'Readiness', title: 'A is open' },
      ],
    });
  });

  it('leaves head, tree and step files as they were when it stops or is cancelled', async () => {
    const { cs, id, keys, changeSets, inProject, state } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await cs.cards.create(SINGLE, keys.B);
    await inProject((ws) => ws.cards.editField(keys.A, OWNER, 'Bob'));
    const before = await state();

    stopped(await changeSets.update(id));
    expect(await state()).toEqual(before);
    await changeSets.cancelUpdate(id);
    expect(await state()).toEqual(before);
    expect(await changeSets.get(id)).toMatchObject({
      updating: false,
      behind: true,
    });
  });

  it('refuses writes while it updates, and tells how far it is', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await cs.cards.edit(keys.B, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    const events: ChangeSetLifecycleEvent[] = [];
    let refused: Promise<unknown> | undefined;
    let info: ReturnType<ChangeSets['get']> | undefined;
    changeSets.subscribe((event) => {
      events.push(event);
      if (event.action === 'updating' && !refused) {
        refused = cs.cards.edit(keys.A, 'Meanwhile');
        refused.catch(() => {});
        info = changeSets.get(id);
      }
    });

    expect((await changeSets.update(id)).status).toBe('updated');

    await expect(refused).rejects.toBeInstanceOf(ChangeSetBusyError);
    expect(await info).toMatchObject({
      updating: true,
      progress: { step: 0, steps: 2 },
    });
    // Told first when it has the changeset, then before each step
    expect(events[0]).toEqual(
      expect.objectContaining({
        action: 'updating',
        id,
        progress: { step: 0, steps: 2 },
      }),
    );
    expect(events[1]).toMatchObject({
      action: 'updating',
      progress: {
        step: 0,
        steps: 2,
        op: {
          kind: 'cards.edit',
          summary: 'Edit content',
          card: { key: keys.A, title: 'A' },
        },
      },
    });
    expect(events[events.length - 1]).toMatchObject({ action: 'updated' });
    expect(await changeSets.get(id)).not.toHaveProperty('progress');
  });

  it('tells how far it is a few times a second at most, and always the first and last steps', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    for (const key of [keys.A, keys.B, keys.C, keys.D]) {
      await cs.cards.editField(key, NOTE, 'n');
    }
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    const steps: number[] = [];
    changeSets.subscribe((event) => {
      if (event.action === 'updating') steps.push(event.progress!.step);
    });
    // The clock stands still, so no step is far enough from the first
    vi.useFakeTimers({ toFake: ['Date'] });

    expect((await changeSets.update(id)).status).toBe('updated');

    // When it has the changeset, then at the first and the last steps
    expect(steps).toEqual([0, 0, 3]);
  });

  it('tells that it updates also when it has no step to make again', async () => {
    const { id, changeSets, inProject } = await demo();
    await inProject((ws) => ws.settings.setName('Renamed'));
    const events: ChangeSetLifecycleEvent[] = [];
    changeSets.subscribe((event) => events.push(event));

    expect((await changeSets.update(id)).status).toBe('updated');

    expect(events.map((event) => [event.action, event.progress])).toEqual([
      ['updating', { step: 0, steps: 0 }],
      ['updated', undefined],
    ]);
  });

  it('tells that it ended when it fails after telling how far it is', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    const actions: string[] = [];
    changeSets.subscribe((event) => actions.push(event.action));
    vi.spyOn(GitManager.prototype, 'moveBranchHere').mockRejectedValue(
      new Error('Moved'),
    );
    vi.spyOn(GitManager.prototype, 'forceCheckout').mockRejectedValueOnce(
      new Error('Crashed'),
    );

    await expect(changeSets.update(id)).rejects.toThrow();

    expect(actions).toEqual(['updating', 'updating', 'stopped']);
  });

  it.each([
    ['before it makes the first step again', 0],
    ['between two steps', 1],
  ])(
    'stops when a file is changed by hand %s, and keeps the change',
    async (_when, step) => {
      const { cs, id, keys, changeSets, inProject, state } = await demo();
      await cs.cards.edit(keys.A, 'Mine\n');
      await cs.cards.edit(keys.B, 'Mine\n');
      await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
      const before = (await state()) as Record<string, unknown>;
      const path = `cardRoot/${keys.C}/c/${keys.D}/index.adoc`;
      const stop = changeSets.subscribe((event) => {
        if (
          event.action === 'updating' &&
          event.progress?.step === step &&
          (step === 0) === !event.progress.op
        ) {
          writeFileSync(join(cs.path, path), 'By hand\n');
          stop();
        }
      });

      await expect(changeSets.update(id)).rejects.toMatchObject({
        code: 'changeset-unrecorded',
        details: { dirty: true, files: [path], commits: [] },
      });

      expect(await readFile(join(cs.path, path), 'utf-8')).toBe('By hand\n');
      const after = (await state()) as Record<string, unknown>;
      expect({ ...after, dirty: '' }).toEqual({ ...before, dirty: '' });
      expect(after.dirty).toBe(` M ${path}\n`);
      expect(await changeSets.get(id)).toMatchObject({
        updating: false,
        unrecordedEdits: { dirty: true, files: [path] },
      });
      // Once it is dropped, the update goes on
      await changeSets.dropUnrecorded(id);
      expect((await changeSets.update(id)).status).toBe('updated');
    },
  );

  it('includes writes made while questions are open', async () => {
    const { cs, id, keys, changeSets, inProject } = await demo();
    await cs.cards.editField(keys.A, OWNER, 'Ann');
    await inProject((ws) => ws.cards.editField(keys.A, OWNER, 'Bob'));
    const [question] = stopped(await changeSets.update(id));

    await cs.cards.edit(keys.B, 'Written meanwhile\n');
    const result = await changeSets.update(id, {
      decisions: { [question.id]: 'skip' },
    });

    expect(result).toMatchObject({ status: 'updated', replayed: 1 });
    expect((await cardOf(cs, keys.B)).content).toBe('Written meanwhile\n');
  });

  it('brings in project changes that were never committed', async () => {
    const { project, main, cs, id, keys, changeSets } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await main.cards.edit(keys.B, 'Not committed\n');

    const result = await changeSets.update(id);

    expect(result).toMatchObject({ status: 'updated' });
    expect((await cardOf(cs, keys.B)).content).toBe('Not committed\n');
    expect(await git(project, 'log', '-1', '--format=%an|%s')).toBe(
      'Cyberismo Bot|Commit changes made in the project\n',
    );
    expect(await git(project, 'status', '--porcelain')).toBe('');
  });

  it('reports and drops changes made outside Cyberismo', async () => {
    const { cs, id, keys, changeSets, inProject, steps } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const [step] = await steps();
    await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
    const file = `cardRoot/${keys.A}/index.adoc`;
    await writeFile(join(cs.path, file), 'By hand');

    expect((await changeSets.get(id)).unrecordedEdits).toEqual({
      dirty: true,
      files: [file],
      commits: [],
    });
    await expect(changeSets.update(id)).rejects.toMatchObject({
      code: 'changeset-unrecorded',
      details: { dirty: true, files: [file], commits: [] },
    });
    await commitAll(cs.path, 'By hand');
    const unrecorded = (await git(cs.path, 'rev-parse', 'HEAD')).trim();
    expect((await changeSets.get(id)).unrecordedEdits).toEqual({
      dirty: false,
      files: [],
      commits: [unrecorded],
    });
    await expect(changeSets.update(id)).rejects.toBeInstanceOf(
      ChangeSetUnrecordedError,
    );

    await changeSets.dropUnrecorded(id);

    expect((await changeSets.get(id)).unrecordedEdits).toBeUndefined();
    expect(await new GitHistory(cs.path).headCommit()).toBe(step.commit);
    expect((await cardOf(cs, keys.A)).content).toBe('Mine\n');
    expect((await changeSets.update(id)).status).toBe('updated');
  });

  it('refuses changes made outside Cyberismo before it reads the project, also when the project has not moved', async () => {
    const { root, dir, project, main, cs, id, base, keys, changeSets } =
      await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    await main.cards.edit(keys.B, 'Not committed\n');
    const file = `cardRoot/${keys.A}/index.adoc`;
    await writeFile(join(cs.path, file), 'By hand');

    await expect(changeSets.update(id)).rejects.toMatchObject({
      code: 'changeset-unrecorded',
      details: { dirty: true, files: [file], commits: [] },
    });
    // What the project has not committed is left as it is
    expect(await new GitHistory(project).headCommit()).toBe(base);
    expect(await git(project, 'status', '--porcelain')).not.toBe('');

    // Undone by hand: the project has nothing to bring in now
    await git(project, 'checkout', '--', '.');
    expect(await git(project, 'status', '--porcelain')).toBe('');
    await expect(changeSets.update(id)).rejects.toBeInstanceOf(
      ChangeSetUnrecordedError,
    );
    // Also in another server over the same folders, which has not opened it
    const { directory } = await localFolder(root, { changeSets: { dir } });
    const other = (await directory.changeSets!('demo', ann, identity))!;
    await expect(other.update(id)).rejects.toMatchObject({
      code: 'changeset-unrecorded',
      details: { dirty: true, files: [file], commits: [] },
    });
    await changeSets.dropUnrecorded(id);
    expect(await changeSets.update(id)).toEqual({ status: 'up-to-date' });
  });

  it('opens the changeset to no write while it drops changes made outside Cyberismo', async () => {
    const opened = await demo();
    const { cs, id, keys, steps } = opened;
    await cs.cards.edit(keys.A, 'Mine\n');
    const [step] = await steps();
    await writeFile(join(cs.path, 'cardRoot', keys.A, 'index.adoc'), 'By hand');
    await commitAll(cs.path, 'By hand');
    // Another server over the same folders, which has not opened it
    const { directory } = await localFolder(opened.root, {
      changeSets: { dir: opened.dir },
    });
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;
    const forceCheckout = GitManager.prototype.forceCheckout;
    let meanwhile: Promise<unknown> | undefined;
    vi.spyOn(GitManager.prototype, 'forceCheckout').mockImplementation(
      async function (this: GitManager, branch: string) {
        await forceCheckout.call(this, branch);
        meanwhile ??= directory
          .open('demo', ann, identity, { target: id })
          .then((ws) => ws.cards.edit(keys.B, 'Meanwhile\n'));
        await meanwhile.catch(() => {});
      },
    );

    await changeSets.dropUnrecorded(id);

    await expect(meanwhile).rejects.toBeInstanceOf(ChangeSetBusyError);
    expect(await new GitHistory(cs.path).headCommit()).toBe(step.commit);
    vi.restoreAllMocks();
    const again = await directory.open('demo', ann, identity, { target: id });
    await again.cards.edit(keys.B, 'Written after\n');
    expect(await steps()).toHaveLength(2);
  });

  it('updates a changeset left on an older schema', async () => {
    const opened = await demo();
    const { root, dir, id, keys, inProject } = opened;
    // A step recorded by an older version, on its schema
    const config = await stepOnOlderSchema(opened, keys.A);
    const onto = await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));

    // Another server over the same folders, which cannot open it as it is
    const { directory } = await localFolder(root, { changeSets: { dir } });
    const changeSets = (await directory.changeSets!('demo', ann, identity))!;
    const result = await changeSets.update(id);

    expect(result).toMatchObject({
      status: 'updated',
      base: onto,
      replayed: 1,
    });
    const cs = await directory.open('demo', ann, identity, { target: id });
    expect((await cardOf(cs, keys.A)).content).toBe('Old\n');
    expect(JSON.parse(await readFile(config, 'utf-8')).schemaVersion).toBe(
      SCHEMA_VERSION,
    );
  });

  it('migrates a changeset rebuilt onto a project left on an older schema', async () => {
    const { project, cs, id, keys, changeSets, steps } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    // The project was put on an older schema behind the tool's back
    const configOf = (path: string) =>
      join(path, '.cards', 'local', 'cardsConfig.json');
    const older = async (message: string) => {
      const settings = JSON.parse(await readFile(configOf(project), 'utf-8'));
      await writeFile(
        configOf(project),
        JSON.stringify({ ...settings, schemaVersion: SCHEMA_VERSION - 1 }),
      );
      await writeFile(
        join(project, 'cardRoot', keys.B, 'index.adoc'),
        `${message}\n`,
      );
      await commitAll(project, message);
    };
    await older('Older');

    expect(await changeSets.update(id)).toMatchObject({
      status: 'updated',
      replayed: 1,
    });
    const migrated = async () => {
      const list = await steps();
      expect(list.map((step) => step.ops.map((op) => op.kind))).toEqual([
        ['system.migrate'],
        ['cards.edit'],
      ]);
      expect(list[0].message).toBe(
        `Migrate changeset to schema ${SCHEMA_VERSION}`,
      );
      expect(
        JSON.parse(await readFile(configOf(cs.path), 'utf-8')).schemaVersion,
      ).toBe(SCHEMA_VERSION);
    };
    await migrated();

    // The migration is made anew, not made again, by the next update
    await older('Older again');
    expect(await changeSets.update(id)).toMatchObject({
      status: 'updated',
      replayed: 1,
    });
    await migrated();
    expect((await cardOf(cs, keys.A)).content).toBe('Mine\n');
    expect((await cardOf(cs, keys.B)).content).toBe('Older again\n');
  });

  it('saves the edits made by hand while a migration is cut short, and puts the changeset back as it was', async () => {
    const { project, cs, id, keys, changeSets, steps } = await demo();
    await cs.cards.edit(keys.A, 'Mine\n');
    const before = await steps();
    const head = await new GitHistory(cs.path).headCommit();
    // The project was put on an older schema behind the tool's back
    const config = join(project, '.cards', 'local', 'cardsConfig.json');
    const settings = JSON.parse(await readFile(config, 'utf-8'));
    await writeFile(
      config,
      JSON.stringify({ ...settings, schemaVersion: SCHEMA_VERSION - 1 }),
    );
    await commitAll(project, 'Older');
    const commit = GitManager.prototype.commit;
    vi.spyOn(GitManager.prototype, 'commit').mockImplementation(async function (
      this: GitManager,
      ...args
    ) {
      if (args[0] === `Migrate changeset to schema ${SCHEMA_VERSION}`) {
        // Edited by hand while the migration runs, which then stops
        await writeFile(
          join(cs.path, 'cardRoot', keys.C, 'index.adoc'),
          'Hand\n',
        );
        throw new Error('Stopped');
      }
      return commit.apply(this, args);
    });

    await expect(changeSets.update(id)).rejects.toThrow('Stopped');
    vi.restoreAllMocks();

    expect(await new GitRepository(cs.path).currentBranch()).toBe(
      `cyberismo/changesets/${id}`,
    );
    expect(await new GitHistory(cs.path).headCommit()).toBe(head);
    expect(await git(cs.path, 'status', '--porcelain')).toBe('');
    expect(await steps()).toEqual(before);
    const { recoveredEdits } = await changeSets.get(id);
    expect(recoveredEdits?.files).toContain(`cardRoot/${keys.C}/index.adoc`);
    expect(
      await git(
        cs.path,
        'show',
        `${recoveredEdits!.ref}:cardRoot/${keys.C}/index.adoc`,
      ),
    ).toBe('Hand\n');
    // Nothing holds the changeset, and the next update migrates it
    expect(await changeSets.update(id)).toMatchObject({ status: 'updated' });
    expect((await cardOf(cs, keys.A)).content).toBe('Mine\n');
  });

  describe('cut short', () => {
    // A rebuild that stops at `at`, as a crash would: the stop path that
    // would undo it fails as well.
    async function cutShort(at: () => void) {
      const opened = await demo();
      const { cs, id, keys, changeSets, inProject } = opened;
      await cs.cards.edit(keys.A, 'Mine\n');
      // Its hooks transition C, which the project transitioned too
      await cs.cards.transition(keys.B, 'Start');
      await inProject((ws) => ws.cards.transition(keys.C, 'Start'));
      const onto = await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
      const oldHead = await new GitHistory(cs.path).headCommit();
      at();
      vi.spyOn(GitManager.prototype, 'forceCheckout').mockRejectedValue(
        new Error('Crashed'),
      );
      await expect(changeSets.update(id)).rejects.toThrow();
      vi.restoreAllMocks();
      expect(opened.store.hasRebuild(id)).toBe(true);
      // Another server over the same folders opens it
      const { directory } = await localFolder(opened.root, {
        changeSets: { dir: opened.dir },
      });
      const again = await directory.open('demo', ann, identity, {
        target: id,
      });
      return { ...opened, again, onto, oldHead };
    }

    it('recovers the old head after the worktree was put on the project', async () => {
      const checkoutDetached = GitManager.prototype.checkoutDetached;
      const { again, id, keys, store, oldHead, steps } = await cutShort(() => {
        vi.spyOn(GitManager.prototype, 'checkoutDetached').mockImplementation(
          async function (this: GitManager, ref: string) {
            await checkoutDetached.call(this, ref);
            throw new Error('Crashed');
          },
        );
      });

      expect(store.hasRebuild(id)).toBe(false);
      expect(await new GitRepository(again.path).currentBranch()).toBe(
        `cyberismo/changesets/${id}`,
      );
      expect(await new GitHistory(again.path).headCommit()).toBe(oldHead);
      expect(await steps()).toHaveLength(2);
      expect((await cardOf(again, keys.A)).content).toBe('Mine\n');
      await again.cards.edit(keys.C, 'Written after\n');
    });

    it('recovers the old head after a step was made again', async () => {
      const commit = GitManager.prototype.commit;
      let commits = 0;
      const { again, id, store, oldHead } = await cutShort(() => {
        vi.spyOn(GitManager.prototype, 'commit').mockImplementation(
          async function (this: GitManager, ...args) {
            if (++commits === 2) throw new Error('Crashed');
            return commit.apply(this, args);
          },
        );
      });

      expect(store.hasRebuild(id)).toBe(false);
      expect(await new GitHistory(again.path).headCommit()).toBe(oldHead);
      expect(await git(again.path, 'status', '--porcelain')).toBe('');
    });

    it('finishes a rebuild whose branch moved before its record was saved', async () => {
      const save = ChangeSetStore.prototype.saveRecord;
      const { again, id, keys, store, onto, oldHead, steps } = await cutShort(
        () => {
          vi.spyOn(ChangeSetStore.prototype, 'saveRecord').mockImplementation(
            async function (this: ChangeSetStore, record) {
              if (record.base === onto) throw new Error('Crashed');
              return save.call(this, record);
            },
          );
        },
      );

      expect(store.hasRebuild(id)).toBe(false);
      expect((await store.record(id))?.base).toBe(onto);
      const head = await new GitHistory(again.path).headCommit();
      expect(head).not.toBe(oldHead);
      expect(await new GitHistory(again.path).isAncestor(onto, head)).toBe(
        true,
      );
      expect(await steps()).toHaveLength(2);
      expect(
        (
          await git(
            again.path,
            'rev-parse',
            `refs/cyberismo/changesets/${id}/previous`,
          )
        ).trim(),
      ).toBe(oldHead);
      expect((await cardOf(again, keys.D)).content).toBe('Theirs\n');
      expect((await cardOf(again, keys.A)).content).toBe('Mine\n');
      // The notices of the update are kept all the same
      const [, start] = await steps();
      expect(await store.notices(id)).toEqual([
        { kind: 'hooks-diverged', opId: start.ops[0].id, cards: [keys.C] },
      ]);
    });

    it('is recovered by the next call of the same server, while its checkout is open', async () => {
      const { cs, id, keys, store, changeSets, inProject } = await demo();
      await cs.cards.edit(keys.A, 'Mine\n');
      await inProject((ws) => ws.cards.edit(keys.D, 'Theirs\n'));
      const oldHead = await new GitHistory(cs.path).headCommit();
      const checkoutDetached = GitManager.prototype.checkoutDetached;
      vi.spyOn(GitManager.prototype, 'checkoutDetached').mockImplementation(
        async function (this: GitManager, ref: string) {
          await checkoutDetached.call(this, ref);
          throw new Error('Crashed');
        },
      );
      vi.spyOn(GitManager.prototype, 'forceCheckout').mockRejectedValue(
        new Error('Crashed'),
      );
      await expect(changeSets.update(id)).rejects.toThrow();
      vi.restoreAllMocks();
      await expect(cs.cards.edit(keys.B, 'Meanwhile\n')).rejects.toBeInstanceOf(
        ChangeSetBusyError,
      );

      await changeSets.cancelUpdate(id);

      expect(store.hasRebuild(id)).toBe(false);
      expect(await new GitRepository(cs.path).currentBranch()).toBe(
        `cyberismo/changesets/${id}`,
      );
      expect(await new GitHistory(cs.path).headCommit()).toBe(oldHead);
      // The open checkout reads the branch again
      expect((await cardOf(cs, keys.D)).content).not.toBe('Theirs\n');
      await cs.cards.edit(keys.B, 'Written after\n');
      expect((await changeSets.update(id)).status).toBe('updated');
    });
  });

  describe('with autopush', () => {
    // A changeset whose write was pushed to a new remote.
    async function pushed() {
      const remote = await tempDir('cyberismo-remote-');
      await git(remote, 'init', '--quiet', '--bare');
      const opened = await demo({
        autocommit: true,
        autopush: true,
        changeSets: { autopush: true },
      });
      const { project, cs, id, keys } = opened;
      await git(project, 'remote', 'add', 'origin', remote);
      const branch = `cyberismo/changesets/${id}`;
      await cs.cards.edit(keys.A, 'Mine\n');
      const oldHead = await new GitHistory(cs.path).headCommit();
      // The write pushed its commit, in the background
      await remoteAt(remote, branch, oldHead);
      await opened.main.cards.edit(keys.D, 'Theirs\n');
      return { ...opened, remote, branch, oldHead };
    }

    async function remoteAt(remote: string, branch: string, head: string) {
      await vi.waitFor(
        async () =>
          expect((await git(remote, 'rev-parse', branch)).trim()).toBe(head),
        { timeout: 20_000, interval: 100 },
      );
    }

    it('pushes the rebuilt branch with a lease', async () => {
      const { project, cs, id, changeSets, remote, branch, oldHead } =
        await pushed();
      const push = vi.spyOn(GitManager.prototype, 'pushBranch');

      const result = await changeSets.update(id);

      expect(result.status).toBe('updated');
      const head = await new GitHistory(cs.path).headCommit();
      await remoteAt(remote, branch, head);
      expect(push).toHaveBeenCalledWith(branch, {
        remote: 'origin',
        forceWithLease: true,
      });
      // The reflog of the previous head
      expect(
        await git(
          project,
          'reflog',
          'show',
          '--format=%H',
          `refs/cyberismo/changesets/${id}/previous`,
        ),
      ).toContain(oldHead);
    });

    it('pushes a rebuilt branch whose push failed with the next write', async () => {
      const { cs, id, keys, changeSets, remote, branch, oldHead } =
        await pushed();
      vi.spyOn(GitSync.prototype, 'push').mockResolvedValue();
      expect((await changeSets.update(id)).status).toBe('updated');
      vi.restoreAllMocks();
      expect((await git(remote, 'rev-parse', branch)).trim()).toBe(oldHead);

      await cs.cards.edit(keys.B, 'Mine too\n');

      await remoteAt(
        remote,
        branch,
        await new GitHistory(cs.path).headCommit(),
      );
    });
  });
});
