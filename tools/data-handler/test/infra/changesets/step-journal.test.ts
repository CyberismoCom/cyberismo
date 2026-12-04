// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChangeSetNotFoundError } from '../../../src/shared/exceptions/index.js';
import {
  ChangeSetStore,
  changeSetBranch,
  isChangeSetId,
} from '../../../src/infra/changesets/store.js';
import type { PendingStep } from '../../../src/infra/changesets/step-journal.js';

const PARENT = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

const pending: PendingStep = {
  v: 1,
  id: 'step-1',
  parent: PARENT,
  actor: { kind: 'user', id: 'writer', name: 'Writer' },
  at: '2026-01-02T03:04:05.000Z',
  timeZone: 'Europe/Helsinki',
  message: 'Edit',
  schemaVersion: 8,
  ops: [],
};

describe('changeset store and step journal', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'step-journal-')));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('keeps each project under its path in the repository', () => {
    expect(ChangeSetStore.of(dir, '').root).toBe(
      join(dir, 'cyberismo', 'projects', '%2F'),
    );
    expect(ChangeSetStore.of(dir, 'docs/a b').root).toBe(
      join(dir, 'cyberismo', 'projects', 'docs%2Fa%20b'),
    );
  });

  it.each(['../../x', 'ABCDEFGH', 'abc', 'abcdefghi', 'abcd/efg', ''])(
    'refuses the changeset id %j before building a path',
    (id) => {
      expect(isChangeSetId(id)).toBe(false);
      expect(() => ChangeSetStore.of(dir, '').journal(id)).toThrow(
        ChangeSetNotFoundError,
      );
    },
  );

  it('files a pending step under its commit', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    await journal.prepare(pending);
    expect(await journal.pending()).toEqual(pending);

    await journal.commit(HEAD);
    expect(await journal.pending()).toBeUndefined();
    expect(await journal.commits()).toEqual([HEAD]);
    expect(await journal.step(HEAD)).toEqual({ ...pending, commit: HEAD });
    // No temporary files are left behind.
    expect(await readdir(journal.dir)).toEqual(['steps']);
  });

  it('refuses to file a step without a pending one, or under a bad SHA', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    await expect(journal.commit(HEAD)).rejects.toThrow('No pending step');
    await journal.prepare(pending);
    await expect(journal.commit('../x')).rejects.toThrow('Not a full commit');
    expect(await journal.commits()).toEqual([]);
  });

  it('adopts a pending step only when its commit landed', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    // Git keeps whole seconds, in the author's time zone.
    const landed = {
      commit: HEAD,
      parent: PARENT,
      date: '2026-01-02T05:04:05+02:00',
    };
    expect(await journal.adopt(landed)).toBe(false);

    await journal.prepare(pending);
    expect(await journal.adopt({ commit: PARENT, date: pending.at })).toBe(
      false,
    );
    expect(await journal.pending()).toBeUndefined();
    expect(await journal.commits()).toEqual([]);

    await journal.prepare(pending);
    expect(await journal.adopt(landed)).toBe(true);
    expect(await journal.step(HEAD)).toEqual({ ...pending, commit: HEAD });
    expect(await journal.pending()).toBeUndefined();
  });

  it('does not adopt a step for a commit made at another time', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    await journal.prepare(pending);
    expect(
      await journal.adopt({
        commit: HEAD,
        parent: PARENT,
        date: '2026-01-02T03:09:00Z',
      }),
    ).toBe(false);
    expect(await journal.commits()).toEqual([]);
    expect(await journal.pending()).toBeUndefined();
  });

  it('keeps a step file that exists already', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    await journal.prepare(pending);
    await journal.commit(HEAD);
    await journal.prepare({ ...pending, id: 'other' });
    expect(
      await journal.adopt({ commit: HEAD, parent: PARENT, date: pending.at }),
    ).toBe(false);
    expect((await journal.step(HEAD))?.id).toBe('step-1');
  });

  it('prunes the step files of commits it is not told to keep', async () => {
    const journal = ChangeSetStore.of(dir, '').journal('abcd1234');
    const OTHER = 'c'.repeat(40);
    for (const sha of [HEAD, OTHER]) {
      await journal.prepare(pending);
      await journal.commit(sha);
    }

    expect(await journal.prune([HEAD, PARENT])).toEqual([OTHER]);
    expect(await journal.commits()).toEqual([HEAD]);
    expect(await journal.prune([HEAD])).toEqual([]);
  });

  it('names the branch of a changeset', () => {
    expect(changeSetBranch('abcd1234')).toBe('cyberismo/changesets/abcd1234');
  });
});
