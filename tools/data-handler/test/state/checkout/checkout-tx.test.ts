// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cp,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleGit } from 'simple-git';

import type { Workspace } from '../../../src/api/workspace.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { runWithCommitContext } from '../../../src/infra/tx/commit-context.js';
import {
  SYSTEM_FRAME,
  type TxRecord,
} from '../../../src/infra/tx/tx-record.js';
import { WorkspaceDisposedError } from '../../../src/shared/exceptions/index.js';
import { checkoutOf } from '../../../src/state/checkout/internal.js';
import { openTestWorkspace } from '../../helpers/open-test-workspace.js';

const fixture = join(
  import.meta.dirname,
  '../../test-data/valid/decision-records',
);
const author = { name: 'Writer', email: 'writer@example.com' };
const actor = { kind: 'user', id: 'writer', name: 'Writer' } as const;

// A git that commits as a test identity, so no global config is needed.
function testGit(dir: string) {
  return simpleGit(dir, {
    config: ['user.name=Test', 'user.email=test@test.com'],
  });
}

// The write seams of a checkout: admission, the time of a write, the undo of
// a moved head and the reload after git moved files.
describe('checkout writes', { timeout: 30_000 }, () => {
  let dir: string;
  let ws: Workspace;

  async function open(autocommit: boolean) {
    ws = await openTestWorkspace(dir, { autocommit, actor, identity: author });
    return checkoutOf(ws);
  }

  beforeEach(async () => {
    // Outside the monorepo, so the project gets its own repository.
    dir = await realpath(await mkdtemp(join(tmpdir(), 'checkout-tx-test-')));
    await cp(fixture, dir, { recursive: true });
    await new GitManager(dir).initialize();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await checkoutOf(ws).dispose();
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  // Content of decision_5 on disk.
  const content = () =>
    readFile(join(dir, 'cardRoot', 'decision_5', 'index.adoc'), 'utf-8');

  it('refuses a write at admission without running the rollback', async () => {
    const checkout = await open(true);
    const rollback = vi.spyOn(checkout.git, 'rollback');
    await writeFile(
      join(dir, 'cardRoot', 'decision_5', 'index.adoc'),
      'Edited by hand',
    );
    await checkout.dispose();

    await expect(ws.cards.edit('decision_5', 'Written')).rejects.toBeInstanceOf(
      WorkspaceDisposedError,
    );
    expect(rollback).not.toHaveBeenCalled();
    expect(await content()).toBe('Edited by hand');
  });

  it('stamps one time on every write of a transaction', async () => {
    const checkout = await open(true);
    let tx: TxRecord | undefined;
    const [created] = await ws.atomic(async () => {
      tx = checkout.lock.currentTx();
      await ws.cards.edit('decision_5', 'Edited');
      await new Promise((resolve) => setTimeout(resolve, 20));
      await ws.cards.transition('decision_6', 'Deprecate');
      return ws.cards.create('decision/templates/decision');
    }, 'Several writes');

    const stamp = tx!.at.toISOString();
    const edited = await ws.cards.details('decision_5');
    const transitioned = await ws.cards.details('decision_6');
    const made = await ws.cards.details(created.key);
    expect(edited.metadata?.lastUpdated).toBe(stamp);
    expect(transitioned.metadata?.lastUpdated).toBe(stamp);
    expect(transitioned.metadata?.lastTransitioned).toBe(stamp);
    expect(made.metadata?.createdAt).toBe(stamp);
    expect(made.metadata?.lastUpdated).toBe(stamp);
    // The commit's author date is the write's time, to the second.
    const authored = await testGit(dir).raw(['log', '-1', '--format=%at']);
    expect(Number(authored.trim())).toBe(Math.floor(tx!.at.getTime() / 1000));
  });

  it('keeps a forced commit time as the author date', async () => {
    await open(true);
    const at = new Date('2026-01-02T03:04:05.678Z');

    await runWithCommitContext({ message: 'Made again', at }, () =>
      ws.cards.edit('decision_5', 'Edited'),
    );

    const git = testGit(dir);
    const [subject, authorDate, authorName] = (
      await git.raw(['log', '-1', '--format=%s%n%at%n%an'])
    )
      .trim()
      .split('\n');
    expect(subject).toBe('Made again');
    expect(Number(authorDate)).toBe(Math.floor(at.getTime() / 1000));
    expect(authorName).toBe(author.name);
    const card = await ws.cards.details('decision_5');
    expect(card.metadata?.lastUpdated).toBe(at.toISOString());
  });

  it.each([true, false])(
    'undoes a moved head before rolling back (autocommit %s)',
    async (autocommit) => {
      const git = testGit(dir);
      const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
      const old = (await git.revparse(['HEAD'])).trim();
      await git.checkoutLocalBranch('ahead');
      await writeFile(
        join(dir, 'cardRoot', 'decision_5', 'index.adoc'),
        'Brought in',
      );
      await git.add('.');
      await git.commit('Ahead');
      await git.checkout(branch);
      const before = await content();

      const checkout = await open(autocommit);
      const order: string[] = [];
      const resetKeep = checkout.git.resetKeep.bind(checkout.git);
      const rollback = checkout.git.rollback.bind(checkout.git);
      vi.spyOn(checkout.git, 'resetKeep').mockImplementation(async (ref) => {
        order.push(`resetKeep ${ref}`);
        return resetKeep(ref);
      });
      vi.spyOn(checkout.git, 'rollback').mockImplementation(async () => {
        order.push('rollback');
        return rollback();
      });

      await expect(
        ws.atomic(async () => {
          checkout.lock.currentTx()!.restoreTo = old;
          await checkout.git.fastForward('ahead');
          await checkout.reload({ updated: ['decision_5'] });
          expect((await ws.cards.details('decision_5')).content).toBe(
            'Brought in',
          );
          throw new Error('Refused after the move');
        }, 'Bring in'),
      ).rejects.toThrow('Refused after the move');

      expect((await git.revparse(['HEAD'])).trim()).toBe(old);
      expect((await git.revparse(['--abbrev-ref', 'HEAD'])).trim()).toBe(
        branch,
      );
      expect(await content()).toBe(before);
      expect((await ws.cards.details('decision_5')).content).toBe(before);
      expect(order).toEqual(
        autocommit ? [`resetKeep ${old}`, 'rollback'] : [`resetKeep ${old}`],
      );
    },
  );

  it('keeps the commit a write set when it has nothing to commit', async () => {
    const checkout = await open(true);
    const head = (await testGit(dir).revparse(['HEAD'])).trim();
    let tx: TxRecord | undefined;

    await checkout.lock.write(SYSTEM_FRAME, async () => {
      tx = checkout.lock.currentTx();
      tx!.commit = head;
    });

    expect(tx!.commit).toBe(head);
  });

  describe('reload', () => {
    // Changes files underneath the checkout as git would.
    async function changeFiles() {
      const card5 = join(dir, 'cardRoot', 'decision_5');
      await writeFile(join(card5, 'index.adoc'), 'Merged content');
      const metadataPath = join(card5, 'index.json');
      const metadata = JSON.parse(await readFile(metadataPath, 'utf-8'));
      await writeFile(
        metadataPath,
        JSON.stringify({ ...metadata, title: 'Merged title' }),
      );
      await rm(join(card5, 'c', 'decision_6'), { recursive: true });
      const configPath = join(dir, '.cards', 'local', 'cardsConfig.json');
      const config = JSON.parse(await readFile(configPath, 'utf-8'));
      await writeFile(
        configPath,
        JSON.stringify({ ...config, name: 'Merged name' }),
      );
    }

    it('picks up files changed underneath', async () => {
      const checkout = await open(false);
      await changeFiles();
      expect((await ws.cards.details('decision_5')).content).not.toBe(
        'Merged content',
      );

      await checkout.reload();

      expect(checkout.lock.isIdle()).toBe(true);
      const card = await ws.cards.details('decision_5');
      expect(card.content).toBe('Merged content');
      expect(card.metadata?.title).toBe('Merged title');
      await expect(ws.cards.details('decision_6')).rejects.toThrow();
      expect(checkout.configuration.name).toBe('Merged name');
    });

    it('records what changed into the running write', async () => {
      const checkout = await open(false);
      await changeFiles();
      let tx: TxRecord | undefined;

      await checkout.lock.write(SYSTEM_FRAME, async () => {
        tx = checkout.lock.currentTx();
        tx!.touched.cards.updated.add('decision_6');
        await checkout.reload({
          updated: ['decision_5'],
          removed: ['decision_6'],
          resources: ['decision/cardTypes/decision'],
          settings: true,
        });
      });

      expect(tx!.touched.cards.updated).toEqual(new Set(['decision_5']));
      expect(tx!.touched.cards.removed).toEqual(new Set(['decision_6']));
      expect(tx!.touched.resources).toEqual(
        new Set(['decision/cardTypes/decision']),
      );
      expect(tx!.touched.settings).toBe(true);
      expect((await ws.cards.details('decision_5')).content).toBe(
        'Merged content',
      );
    });
  });
});
