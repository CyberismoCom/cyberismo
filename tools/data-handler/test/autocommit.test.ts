// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';

import { type Workspace } from '../src/api/workspace.js';
import { runWithCommitContext } from '../src/infra/tx/commit-context.js';
import { SYSTEM_FRAME, type TxRecord } from '../src/infra/tx/tx-record.js';
import { resourceName } from '../src/shared/utils/resource-utils.js';
import { checkoutOf } from '../src/state/checkout/internal.js';
import { openTestWorkspace } from './helpers/open-test-workspace.js';

const fixture = join(import.meta.dirname, 'test-data/valid/decision-records');
const author = { name: 'Writer', email: 'writer@example.com' };
const actor = { kind: 'user', id: 'writer', name: 'Writer' } as const;

// Each outermost write under autocommit makes exactly one commit of its own.
describe('autocommit', () => {
  let dir: string;
  let cm: Workspace;

  beforeEach(async () => {
    // Outside the monorepo, so the project gets its own repository.
    dir = await mkdtemp(join(tmpdir(), 'autocommit-test-'));
    await cp(fixture, dir, { recursive: true });
    cm = await openTestWorkspace(dir, {
      autocommit: true,
      actor,
      identity: author,
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  interface Write {
    setup?: () => Promise<string>;
    write: (setupResult: string) => Promise<unknown>;
    message: (setupResult: string) => string;
  }

  const writes: Record<string, Write> = {
    'card create': {
      write: () => cm.cards.create('decision/templates/decision'),
      message: () => 'Create card from template decision/templates/decision',
    },
    'card edit': {
      write: () => cm.cards.edit('decision_5', 'edited'),
      message: () => 'Edit content of decision_5',
    },
    'card move': {
      write: () => cm.cards.move('decision_6', 'root'),
      message: () => 'Move card decision_6 to root',
    },
    'card rank': {
      // A second root card, ranked after decision_5, to move first.
      setup: async () =>
        (await cm.cards.create('decision/templates/decision'))[0].key,
      write: (key) => cm.cards.rankFirst(key),
      message: (key) => `Rank card ${key} first`,
    },
    'card remove': {
      write: () => cm.cards.remove('decision_6'),
      message: () => 'Remove card decision_6',
    },
    label: {
      write: () => cm.cards.addLabel('decision_5', 'urgent'),
      message: () => 'Add label urgent to decision_5',
    },
    'resource create': {
      write: () =>
        cm.resources.create('newField', 'fieldTypes', {
          dataType: 'shortText',
        }),
      message: () => 'Create field type newField',
    },
    'resource create by change': {
      write: () =>
        cm.changes.apply({
          kind: 'create',
          target: resourceName('decision/fieldTypes/newField'),
          params: { dataType: 'shortText' },
        }),
      message: () => 'Create field type decision/fieldTypes/newField',
    },
    'resource edit': {
      write: () =>
        cm.changes.apply({
          kind: 'edit',
          target: resourceName('decision/fieldTypes/admins'),
          updateKey: { key: 'displayName' },
          operation: { name: 'change', target: 'Administrators', to: 'Admins' },
        }),
      message: () => 'Update decision/fieldTypes/admins',
    },
  };

  it.each(Object.keys(writes))('commits a %s on its own', async (kind) => {
    const { setup, write, message } = writes[kind];
    const git = simpleGit(dir);
    const setupResult = setup ? await setup() : '';
    const before = (await git.log()).total;

    await write(setupResult);

    const log = await git.log();
    expect(log.total).toBe(before + 1);
    expect(log.latest!.message).toBe(message(setupResult));
    expect(log.latest!.author_name).toBe(author.name);
    expect((await git.status()).isClean()).toBe(true);
  });

  it('stamps one time on every write of a transaction', async () => {
    const checkout = checkoutOf(cm);
    let tx: TxRecord | undefined;
    const [created] = await cm.atomic(async () => {
      tx = checkout.lock.currentTx();
      await cm.cards.edit('decision_5', 'Edited');
      await new Promise((resolve) => setTimeout(resolve, 20));
      await cm.cards.transition('decision_6', 'Deprecate');
      return cm.cards.create('decision/templates/decision');
    }, 'Several writes');

    const stamp = tx!.at.toISOString();
    const edited = await cm.cards.details('decision_5');
    const transitioned = await cm.cards.details('decision_6');
    const made = await cm.cards.details(created.key);
    expect(edited.metadata?.lastUpdated).toBe(stamp);
    expect(transitioned.metadata?.lastUpdated).toBe(stamp);
    expect(transitioned.metadata?.lastTransitioned).toBe(stamp);
    expect(made.metadata?.createdAt).toBe(stamp);
    expect(made.metadata?.lastUpdated).toBe(stamp);
    // The commit's author date is the write's time, to the second.
    const authored = await simpleGit(dir).raw(['log', '-1', '--format=%at']);
    expect(Number(authored.trim())).toBe(Math.floor(tx!.at.getTime() / 1000));
  });

  it('keeps a forced commit time as the author date', async () => {
    const at = new Date('2026-01-02T03:04:05.678Z');

    await runWithCommitContext({ message: 'Made again', at }, () =>
      cm.cards.edit('decision_5', 'Edited'),
    );

    const [subject, authorDate, authorName] = (
      await simpleGit(dir).raw(['log', '-1', '--format=%s%n%at%n%an'])
    )
      .trim()
      .split('\n');
    expect(subject).toBe('Made again');
    expect(Number(authorDate)).toBe(Math.floor(at.getTime() / 1000));
    expect(authorName).toBe(author.name);
    const card = await cm.cards.details('decision_5');
    expect(card.metadata?.lastUpdated).toBe(at.toISOString());
  });

  it('keeps the commit a write set when it has nothing to commit', async () => {
    const checkout = checkoutOf(cm);
    const head = (await simpleGit(dir).revparse(['HEAD'])).trim();
    let tx: TxRecord | undefined;

    await checkout.lock.write(SYSTEM_FRAME, async () => {
      tx = checkout.lock.currentTx();
      tx!.commit = head;
    });

    expect(tx!.commit).toBe(head);
  });
});
