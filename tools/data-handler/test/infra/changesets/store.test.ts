// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  changeSetBranch,
  changeSetIdOf,
  ChangeSetStore,
  type ChangeSetRecord,
} from '../../../src/infra/changesets/store.js';
import { GitManager } from '../../../src/infra/git/git-manager.js';
import { ChangeSetNotFoundError } from '../../../src/shared/exceptions/index.js';

const owner = { kind: 'user', id: 'ann', name: 'Ann' } as const;

function recordOf(
  id: string,
  created: string,
  status: ChangeSetRecord['status'] = 'active',
): ChangeSetRecord {
  return {
    v: 1,
    id,
    title: `Changeset ${id}`,
    owner,
    created,
    branch: changeSetBranch(id),
    base: 'a'.repeat(40),
    status,
  };
}

describe('ChangeSetStore', () => {
  let dir: string;
  let store: ChangeSetStore;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'changeset-store-')));
    store = ChangeSetStore.of(join(dir, '.git'), 'projects/one');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('keeps each project apart under its path in the repository', () => {
    expect(store.root).toBe(
      join(dir, '.git', 'cyberismo', 'projects', 'projects%2Fone'),
    );
    expect(ChangeSetStore.of(join(dir, '.git'), '').root).toBe(
      join(dir, '.git', 'cyberismo', 'projects', '%2F'),
    );
  });

  it('saves records and lists them oldest first', async () => {
    expect(store.exists()).toBe(false);
    expect(await store.records()).toEqual([]);
    const later = recordOf('bbbbbbbb', '2026-01-02T00:00:00.000Z');
    const earlier = recordOf('cccccccc', '2026-01-01T00:00:00.000Z');
    const same = recordOf('aaaaaaaa', '2026-01-02T00:00:00.000Z', 'merged');

    for (const record of [later, earlier, same]) {
      await store.saveRecord(record);
    }

    expect(store.exists()).toBe(true);
    expect(await store.record('bbbbbbbb')).toEqual(later);
    expect(await store.record('dddddddd')).toBeUndefined();
    expect(await store.records()).toEqual([earlier, same, later]);
    expect(await store.openIds()).toEqual(['cccccccc', 'bbbbbbbb']);
  });

  it('skips folders that are not changesets', async () => {
    await store.saveRecord(recordOf('aaaaaaaa', '2026-01-01T00:00:00.000Z'));
    await mkdir(join(store.root, 'changesets', 'not-an-id'), {
      recursive: true,
    });
    await mkdir(join(store.root, 'changesets', 'bbbbbbbb'));

    expect((await store.records()).map((record) => record.id)).toEqual([
      'aaaaaaaa',
    ]);
  });

  it('refuses an id that is not a changeset id', async () => {
    await expect(store.record('../../x')).rejects.toThrow(
      ChangeSetNotFoundError,
    );
    expect(() => store.hasRebuild('UPPERCAS')).toThrow(ChangeSetNotFoundError);
  });

  it("keeps each actor's active changeset", async () => {
    expect(await store.active()).toEqual({});
    await mkdir(store.root, { recursive: true });

    await store.saveActive({ ann: 'aaaaaaaa', bob: 'bbbbbbbb' });

    expect(await store.active()).toEqual({ ann: 'aaaaaaaa', bob: 'bbbbbbbb' });
  });

  it('tells when a rebuild is under way', async () => {
    await store.saveRecord(recordOf('aaaaaaaa', '2026-01-01T00:00:00.000Z'));
    expect(store.hasRebuild('aaaaaaaa')).toBe(false);

    await writeFile(join(store.changeSetDir('aaaaaaaa'), 'rebuild.json'), '{}');

    expect(store.hasRebuild('aaaaaaaa')).toBe(true);
  });

  it('keeps the journal of a rebuild, the answers and the dropped ops', async () => {
    const id = 'abcd1234';
    const journal = {
      v: 1,
      oldHead: 'a'.repeat(40),
      base: 'b'.repeat(40),
      onto: 'c'.repeat(40),
      mode: 'update',
      startedAt: '2026-12-04T10:00:00.000Z',
    } as const;
    await store.saveRebuild(id, journal);
    expect(await store.rebuild(id)).toEqual(journal);
    expect(store.hasRebuild(id)).toBe(true);
    await store.removeRebuild(id);
    expect(await store.rebuild(id)).toBeUndefined();

    const decision = {
      answer: 'skip',
      projectAfter: null,
      onto: journal.onto,
      at: journal.startedAt,
      by: owner,
    } as const;
    expect(await store.decisions(id)).toEqual({});
    await store.saveDecisions(id, { 'missing:card:K': decision });
    expect(await store.decisions(id)).toEqual({ 'missing:card:K': decision });
    await store.saveDecisions(id, {});
    expect(await store.decisions(id)).toEqual({});

    const dropped = { op: 'o1', why: 'chosen', onto: 'c', at: 'now' } as const;
    await store.appendDropped(id, [dropped]);
    await store.appendDropped(id, [{ ...dropped, op: 'o2' }]);
    expect((await store.dropped(id)).map((entry) => entry.op)).toEqual([
      'o1',
      'o2',
    ]);
  });

  it('runs the management writes of one project one at a time', async () => {
    const other = ChangeSetStore.of(join(dir, '.git'), 'projects/one');
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));

    const first = store.serially(async () => {
      order.push('first starts');
      await held;
      order.push('first ends');
    });
    const failing = other.serially(async () => {
      order.push('second');
      throw new Error('fails');
    });
    const third = store.serially(async () => {
      order.push('third');
      return 3;
    });
    // Another project does not wait
    const elsewhere = ChangeSetStore.of(join(dir, '.git'), '').serially(
      async () => order.push('elsewhere'),
    );
    await elsewhere;
    release();

    await first;
    await expect(failing).rejects.toThrow('fails');
    expect(await third).toBe(3);
    expect(order).toEqual([
      'first starts',
      'elsewhere',
      'first ends',
      'second',
      'third',
    ]);
  });

  it('finds the store of a project in a repository, and none outside one', async () => {
    const project = join(dir, 'repo', 'one');
    await mkdir(join(project, 'cardRoot'), { recursive: true });
    await mkdir(join(project, '.cards'), { recursive: true });
    await writeFile(join(project, 'cardRoot', 'a.txt'), 'a');
    await new GitManager(join(dir, 'repo')).initialize();

    expect((await ChangeSetStore.forProject(project))?.root).toBe(
      join(dir, 'repo', '.git', 'cyberismo', 'projects', 'one'),
    );
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'no-repo-')));
    try {
      expect(await ChangeSetStore.forProject(outside)).toBeUndefined();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('names the changeset of a branch', () => {
    expect(changeSetIdOf('cyberismo/changesets/abcd1234')).toBe('abcd1234');
    expect(changeSetIdOf('cyberismo/changesets/ABCD1234')).toBeUndefined();
    expect(changeSetIdOf('cyberismo/changesets/abcd12345')).toBeUndefined();
    expect(changeSetIdOf('main')).toBeUndefined();
    expect(changeSetIdOf('x/cyberismo/changesets/abcd1234')).toBeUndefined();
  });
});
