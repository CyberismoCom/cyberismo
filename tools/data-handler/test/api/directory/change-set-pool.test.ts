// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChangeSetPool } from '../../../src/api/directory/change-set-pool.js';
import { WorkspaceDisposedError } from '../../../src/shared/exceptions/index.js';
import type { ChangeSetBinding } from '../../../src/state/checkout/change-set-binding.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';

// A stand-in for a changeset's checkout: busy while `busy` is set.
interface FakeCheckout {
  busy: boolean;
  disposed: boolean;
  changeSet: Partial<ChangeSetBinding>;
  lock: { isIdle(): boolean };
  dispose(): Promise<void>;
}

function fake(): FakeCheckout {
  const checkout: FakeCheckout = {
    busy: false,
    disposed: false,
    changeSet: { rebuilding: false },
    lock: { isIdle: () => !checkout.busy },
    dispose: async () => {
      checkout.disposed = true;
    },
  };
  return checkout;
}

const opener = (checkout: FakeCheckout) => async () =>
  checkout as unknown as Checkout;

describe('ChangeSetPool', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens a checkout once, however many ask at the same time', async () => {
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const open = vi.fn(opener(fake()));

    const [first, second] = await Promise.all([
      pool.acquire('repo#one#a', open),
      pool.acquire('repo#one#a', open),
    ]);

    expect(first).toBe(second);
    expect(await pool.acquire('repo#one#a', open)).toBe(first);
    expect(open).toHaveBeenCalledTimes(1);
    expect(pool.peek('repo#one#a')).toBe(first);
  });

  it('opens again after a failed open', async () => {
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const checkout = fake();

    await expect(
      pool.acquire('repo#one#a', async () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');

    expect(await pool.acquire('repo#one#a', opener(checkout))).toBe(checkout);
  });

  it('closes the least recently used beyond the limit, but none in use', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const pool = new ChangeSetPool({ maxOpen: 1 });
    const [a, b, c] = [fake(), fake(), fake()];
    const closed: string[] = [];
    pool.onClosed((key) => closed.push(key));

    await pool.acquire('repo#one#a', opener(a));
    a.busy = true;
    vi.advanceTimersByTime(11_000);
    await pool.acquire('repo#one#b', opener(b));
    // A is in use, B was handed out a moment ago
    expect([a.disposed, b.disposed]).toEqual([false, false]);

    a.busy = false;
    vi.advanceTimersByTime(11_000);
    await pool.acquire('repo#two#c', opener(c));

    expect([a.disposed, b.disposed, c.disposed]).toEqual([true, true, false]);
    expect(closed).toEqual(['repo#one#a', 'repo#one#b']);
    expect(pool.peek('repo#one#a')).toBeUndefined();
  });

  it('closes the one handed out least recently, not the one opened first', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const pool = new ChangeSetPool({ maxOpen: 2 });
    const [a, b, c] = [fake(), fake(), fake()];

    await pool.acquire('repo#one#a', opener(a));
    await pool.acquire('repo#one#b', opener(b));
    await pool.acquire('repo#one#a', opener(a));
    vi.advanceTimersByTime(11_000);
    await pool.acquire('repo#one#c', opener(c));

    expect([a.disposed, b.disposed, c.disposed]).toEqual([false, true, false]);
  });

  it.each<[string, Partial<ChangeSetBinding>]>([
    ['an update', { gate: { token: Symbol('update'), doing: 'update' } }],
    ['a rebuild', { rebuilding: true }],
  ])('keeps a checkout open while %s holds its changeset', async (_, held) => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const pool = new ChangeSetPool({ maxOpen: 1 });
    const [a, b] = [fake(), fake()];
    Object.assign(a.changeSet, held);

    await pool.acquire('repo#one#a', opener(a));
    vi.advanceTimersByTime(11_000);
    await pool.acquire('repo#one#b', opener(b));

    expect(a.disposed).toBe(false);
  });

  it('closes checkouts left unused for the idle time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const [a, b] = [fake(), fake()];
    await pool.acquire('repo#one#a', opener(a));
    await pool.acquire('repo#one#b', opener(b));

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await pool.acquire('repo#one#b', opener(b));
    await vi.advanceTimersByTimeAsync(6 * 60_000);

    expect([a.disposed, b.disposed]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(b.disposed).toBe(true);
    // Nothing is left to sweep
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands out no checkout that a close holds, once an open of it has ended', async () => {
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const a = fake();
    let opened!: () => void;
    const opening = pool.acquire('repo#one#a', async () => {
      await new Promise<void>((resolve) => (opened = resolve));
      return a as unknown as Checkout;
    });
    const seen: unknown[] = [];

    const closing = pool.whileClosing(
      'repo#one#a',
      () => new Error('closing'),
      async (checkout) => {
        seen.push(checkout);
        await expect(
          pool.acquire('repo#one#a', opener(fake())),
        ).rejects.toThrow('closing');
        await expect(
          pool.whileClosing(
            'repo#one#a',
            () => new Error('twice'),
            async () => {},
          ),
        ).rejects.toThrow('closing');
      },
    );
    opened();
    await closing;

    expect(await opening).toBe(a);
    expect(seen).toEqual([a]);
    expect(await pool.acquire('repo#one#a', opener(fake()))).toBe(a);
  });

  it('keeps checkouts for the times it is given', async () => {
    const pool = new ChangeSetPool({ maxOpen: 1, graceMs: 20, idleMs: 100 });
    const [a, b] = [fake(), fake()];
    await pool.acquire('repo#one#a', opener(a));
    await new Promise((resolve) => setTimeout(resolve, 40));
    await pool.acquire('repo#one#b', opener(b));
    // A was handed out longer ago than the grace time
    expect([a.disposed, b.disposed]).toEqual([true, false]);

    for (let i = 0; i < 50 && !b.disposed; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(b.disposed).toBe(true);
  });

  it('closes every checkout when disposed, and opens none after', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const [a, b, c] = [fake(), fake(), fake()];
    const closed: string[] = [];
    pool.onClosed((key) => closed.push(key));
    await pool.acquire('repo#one#a', opener(a));
    await pool.acquire('repo#two#b', opener(b));
    let opened!: () => void;
    const opening = pool.acquire('repo#one#c', async () => {
      await new Promise<void>((resolve) => (opened = resolve));
      return c as unknown as Checkout;
    });

    const disposing = pool.dispose();
    opened();
    await disposing;

    expect(await opening).toBe(c);
    expect([a.disposed, b.disposed, c.disposed]).toEqual([true, true, true]);
    expect(closed.toSorted()).toEqual([
      'repo#one#a',
      'repo#one#c',
      'repo#two#b',
    ]);
    expect(vi.getTimerCount()).toBe(0);
    await expect(pool.acquire('repo#one#a', opener(fake()))).rejects.toThrow(
      WorkspaceDisposedError,
    );
  });

  it("closes a project's checkouts", async () => {
    const pool = new ChangeSetPool({ maxOpen: 3 });
    const [a, b, c] = [fake(), fake(), fake()];
    await pool.acquire('repo#one#a', opener(a));
    await pool.acquire('repo#one#b', opener(b));
    await pool.acquire('repo#one-more#c', opener(c));

    await pool.evictProject('repo#one');
    expect([a.disposed, b.disposed, c.disposed]).toEqual([true, true, false]);

    await pool.evictProject('repo#one-more');
    expect(c.disposed).toBe(true);
    // Closing one that is not open does nothing
    await pool.evict('repo#one#a');
  });
});
