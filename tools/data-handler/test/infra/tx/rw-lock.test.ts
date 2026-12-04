// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, describe, it } from 'vitest';

import { RWLock, read, write } from '../../../src/infra/tx/rw-lock.js';
import { runWithCommitContext } from '../../../src/infra/tx/commit-context.js';
import { frozenTime, now } from '../../../src/shared/utils/clock.js';
import { MissingActorError } from '../../../src/shared/exceptions/index.js';
import type { TxRecord } from '../../../src/infra/tx/tx-record.js';
import { deferred } from '../../test-utils.js';
import { SYSTEM_FRAME } from '../../../src/infra/tx/tx-record.js';

describe('RWLock', () => {
  describe('basic read/write', () => {
    it('should allow a single read', async () => {
      const lock = new RWLock();
      const result = await lock.read(async () => 42);
      expect(result).toBe(42);
    });

    it('should allow a single write', async () => {
      const lock = new RWLock();
      const result = await lock.write(SYSTEM_FRAME, async () => 'done');
      expect(result).toBe('done');
    });

    it('should propagate errors from read and release the lock', async () => {
      const lock = new RWLock();

      await expect(
        lock.read(async () => {
          throw new Error('read error');
        }),
      ).rejects.toThrow('read error');
      // Lock should be released — a subsequent write should work
      const result = await lock.write(SYSTEM_FRAME, async () => 'ok');
      expect(result).toBe('ok');
    });

    it('should propagate errors from write and release the lock', async () => {
      const lock = new RWLock();

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('write error');
        }),
      ).rejects.toThrow('write error');

      // Lock should be released — a subsequent read should work
      const result = await lock.read(async () => 'ok');
      expect(result).toBe('ok');
    });

    it('refuses the reads and writes its admission check throws for', async () => {
      let refused = true;
      const lock = new RWLock('test', () => {
        if (refused) throw new Error('refused');
      });

      await expect(lock.write(SYSTEM_FRAME, async () => 'no')).rejects.toThrow(
        'refused',
      );
      await expect(lock.read(async () => 'no')).rejects.toThrow('refused');
      // A refusal releases the lock.
      refused = false;
      expect(await lock.write(SYSTEM_FRAME, async () => 'ok')).toBe('ok');
      expect(await lock.read(async () => 'ok')).toBe('ok');
    });

    it('runs exclusive work once the running read has ended, unchecked by admission, and refuses it inside a lock', async () => {
      const order: string[] = [];
      const lock = new RWLock('test', () => {
        if (order.length > 0) throw new Error('refused');
      });
      const held = deferred();
      const running = lock.read(async () => {
        await held.promise;
        order.push('read');
      });
      const exclusive = lock.exclusive(async () => {
        order.push('exclusive');
      });
      held.resolve();
      await Promise.all([running, exclusive]);

      expect(order).toEqual(['read', 'exclusive']);
      // Admission refuses everything from now on.
      expect(await lock.exclusive(async () => 'ok')).toBe('ok');
      await expect(lock.write(SYSTEM_FRAME, async () => 0)).rejects.toThrow(
        'refused',
      );
      const other = new RWLock();
      await expect(
        other.write(SYSTEM_FRAME, () => other.exclusive(async () => 0)),
      ).rejects.toThrow(/holding the lock/);
    });
  });

  describe('admission', () => {
    it('awaits an admission check, which gets the mode and the frame', async () => {
      const pass = Symbol('pass');
      const seen: [string, symbol | undefined][] = [];
      const lock = new RWLock('test', async (mode, frame) => {
        await Promise.resolve();
        seen.push([mode, frame?.pass]);
        if (mode === 'write' && frame?.pass !== pass) {
          throw new Error('busy');
        }
      });

      expect(await lock.read(async () => 'read')).toBe('read');
      await expect(lock.write(SYSTEM_FRAME, async () => 'no')).rejects.toThrow(
        'busy',
      );
      expect(
        await lock.write({ ...SYSTEM_FRAME, pass }, async () => 'passed'),
      ).toBe('passed');
      expect(seen).toEqual([
        ['read', undefined],
        ['write', undefined],
        ['write', pass],
      ]);
    });

    it('refuses a write at admission without running the rollback', async () => {
      const hooks: string[] = [];
      const lock = new RWLock('test', async () => {
        throw new Error('refused');
      });
      lock.onAfterWrite(async () => {
        hooks.push('after');
      });
      lock.onWriteError(async () => {
        hooks.push('rollback');
      });
      lock.onReleased(() => hooks.push('released'));
      let ran = false;

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          ran = true;
        }),
      ).rejects.toThrow('refused');
      expect(ran).toBe(false);
      expect(hooks).toEqual([]);
      expect(lock.isIdle()).toBe(true);
    });

    it("runs the frame's own check after the admission check, and refuses a write it throws for without any hook", async () => {
      const order: string[] = [];
      const lock = new RWLock('test', async () => {
        order.push('admit');
      });
      lock.onAfterWrite(async () => {
        order.push('after');
      });
      lock.onWriteError(async () => {
        order.push('rollback');
      });
      let ran = false;

      await expect(
        lock.write(
          {
            ...SYSTEM_FRAME,
            check: async () => {
              order.push('check');
              throw new Error('refused');
            },
          },
          async () => {
            ran = true;
          },
        ),
      ).rejects.toThrow('refused');
      expect(ran).toBe(false);
      expect(order).toEqual(['admit', 'check']);
      expect(lock.isIdle()).toBe(true);
      // A check that passes lets the write run
      expect(
        await lock.write(
          { ...SYSTEM_FRAME, check: async () => {} },
          async () => 'ran',
        ),
      ).toBe('ran');
    });

    it('is idle only while no read or write runs or waits', async () => {
      const lock = new RWLock();
      expect(lock.isIdle()).toBe(true);

      const held = deferred();
      const running = lock.read(() => held.promise);
      expect(lock.isIdle()).toBe(false);
      const waiting = lock.write(SYSTEM_FRAME, async () => {});
      held.resolve();
      await running;
      expect(lock.isIdle()).toBe(false);
      await waiting;
      expect(lock.isIdle()).toBe(true);
    });
  });

  describe('concurrent reads', () => {
    it('should allow concurrent reads to proceed in parallel', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const r1Started = deferred();
      const r2Started = deferred();

      const r1 = lock.read(async () => {
        log.push('r1-start');
        r1Started.resolve();
        await r2Started.promise;
        log.push('r1-end');
      });

      const r2 = lock.read(async () => {
        log.push('r2-start');
        r2Started.resolve();
        await r1Started.promise;
        log.push('r2-end');
      });

      await Promise.all([r1, r2]);

      // Both reads should start before either ends
      expect(log.indexOf('r1-start')).toBeLessThan(log.indexOf('r1-end'));
      expect(log.indexOf('r2-start')).toBeLessThan(log.indexOf('r2-end'));
      // Both should have started before both ended
      const starts = [log.indexOf('r1-start'), log.indexOf('r2-start')];
      const ends = [log.indexOf('r1-end'), log.indexOf('r2-end')];
      expect(Math.max(...starts)).toBeLessThan(Math.min(...ends));
    });
  });

  describe('write exclusion', () => {
    it('should block reads while writing', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const entered = deferred();
      const proceed = deferred();

      const w1 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w1-start');
        entered.resolve();
        await proceed.promise;
        log.push('w1-end');
      });

      await entered.promise;

      const r1 = lock.read(async () => {
        log.push('r1-start');
        log.push('r1-end');
      });

      proceed.resolve();

      await Promise.all([w1, r1]);

      // Read should start only after write ends
      expect(log.indexOf('w1-end')).toBeLessThan(log.indexOf('r1-start'));
    });

    it('should block other writes while writing', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const entered = deferred();
      const proceed = deferred();

      const w1 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w1-start');
        entered.resolve();
        await proceed.promise;
        log.push('w1-end');
      });

      await entered.promise;

      const w2 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w2-start');
        log.push('w2-end');
      });

      proceed.resolve();

      await Promise.all([w1, w2]);

      // Second write should start only after first write ends
      expect(log.indexOf('w1-end')).toBeLessThan(log.indexOf('w2-start'));
    });

    it('should block writes while reading', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const entered = deferred();
      const proceed = deferred();

      const r1 = lock.read(async () => {
        log.push('r1-start');
        entered.resolve();
        await proceed.promise;
        log.push('r1-end');
      });

      await entered.promise;

      const w1 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w1-start');
        log.push('w1-end');
      });

      proceed.resolve();

      await Promise.all([r1, w1]);

      // Write should start only after read ends
      expect(log.indexOf('r1-end')).toBeLessThan(log.indexOf('w1-start'));
    });
  });

  describe('writer priority', () => {
    it('should prioritize waiting writers over new readers', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const entered = deferred();
      const proceed = deferred();

      // Start a read to hold the lock
      const r1 = lock.read(async () => {
        log.push('r1-start');
        entered.resolve();
        await proceed.promise;
        log.push('r1-end');
      });

      await entered.promise;

      // Queue a writer — it should wait for r1 to finish
      const w1 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w1-start');
        log.push('w1-end');
      });

      // Queue another reader — it should wait for the writer.
      const r2 = lock.read(async () => {
        log.push('r2-start');
        log.push('r2-end');
      });

      proceed.resolve();

      await Promise.all([r1, w1, r2]);

      // Writer should run before the second reader
      expect(log.indexOf('w1-start')).toBeLessThan(log.indexOf('r2-start'));
    });
  });

  describe('reentrancy', () => {
    it('should allow nested read-in-read', async () => {
      const lock = new RWLock();
      const result = await lock.read(async () => {
        return lock.read(async () => 'nested');
      });
      expect(result).toBe('nested');
    });

    it('should allow nested write-in-write', async () => {
      const lock = new RWLock();
      const result = await lock.write(SYSTEM_FRAME, async () => {
        return lock.write(SYSTEM_FRAME, async () => 'nested');
      });
      expect(result).toBe('nested');
    });

    it('should allow nested read-in-write', async () => {
      const lock = new RWLock();
      const result = await lock.write(SYSTEM_FRAME, async () => {
        return lock.read(async () => 'nested');
      });
      expect(result).toBe('nested');
    });

    it('should reject nested write-in-read', async () => {
      const lock = new RWLock();

      await expect(
        lock.read(async () => {
          await lock.write(SYSTEM_FRAME, async () => 'should not reach');
        }),
      ).rejects.toThrow('Cannot acquire write lock while holding read lock');
    });

    it('should not treat leaked async continuations as reentrant', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      // Resolve function that will be called from inside the write scope
      let leakedResolve!: () => void;
      const leakedPromise = new Promise<void>((resolve) => {
        leakedResolve = resolve;
      });

      const leakedAttempted = deferred();

      await lock.write(SYSTEM_FRAME, async () => {
        // Schedule work that will run after the lock is released.
        // It inherits the ALS context but should NOT skip locking if it was released.
        setTimeout(() => {
          void (async () => {
            leakedAttempted.resolve();
            await lock.write(SYSTEM_FRAME, async () => {
              log.push('leaked-start');
              log.push('leaked-end');
            });
            leakedResolve();
          })();
        }, 0);

        log.push('w1');
      });

      // Start another write that should serialize with the leaked one.
      // w2 holds the lock until the leaked write has attempted acquisition.
      const w2 = lock.write(SYSTEM_FRAME, async () => {
        log.push('w2-start');
        await leakedAttempted.promise;
        log.push('w2-end');
      });

      await Promise.all([w2, leakedPromise]);

      expect(log).toEqual([
        'w1',
        'w2-start',
        'w2-end',
        'leaked-start',
        'leaked-end',
      ]);
    });
  });

  describe('after-write hooks', () => {
    it('should fire after outermost write succeeds', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      lock.onAfterWrite(async () => {
        log.push('hook');
      });

      await lock.write(SYSTEM_FRAME, async () => {
        log.push('write');
      });

      expect(log).toEqual(['write', 'hook']);
    });

    it('should not fire hooks on inner (reentrant) writes', async () => {
      const lock = new RWLock();
      let hookCallCount = 0;

      lock.onAfterWrite(async () => {
        hookCallCount++;
      });

      await lock.write(SYSTEM_FRAME, async () => {
        await lock.write(SYSTEM_FRAME, async () => {
          // inner write
        });
      });

      expect(hookCallCount).toBe(1);
    });

    it('should not fire hooks when write throws', async () => {
      const lock = new RWLock();
      let hookCalled = false;

      lock.onAfterWrite(async () => {
        hookCalled = true;
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('fail');
        }),
      ).rejects.toThrow();

      expect(hookCalled).toBe(false);
    });

    it('should fire multiple hooks in order', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      lock.onAfterWrite(async () => {
        log.push('hook1');
      });
      lock.onAfterWrite(async () => {
        log.push('hook2');
      });

      await lock.write(SYSTEM_FRAME, async () => {
        log.push('write');
      });

      expect(log).toEqual(['write', 'hook1', 'hook2']);
    });
  });

  describe('write-error hooks', () => {
    it('should fire onWriteError hook when write fn throws', async () => {
      const lock = new RWLock();
      let hookCalled = false;

      lock.onWriteError(async () => {
        hookCalled = true;
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('fail');
        }),
      ).rejects.toThrow();

      expect(hookCalled).toBe(true);
    });

    it('should NOT fire onWriteError hook on success', async () => {
      const lock = new RWLock();
      let hookCalled = false;

      lock.onWriteError(async () => {
        hookCalled = true;
      });

      await lock.write(SYSTEM_FRAME, async () => 'ok');

      expect(hookCalled).toBe(false);
    });

    it('should NOT fire onWriteError hook for nested writes', async () => {
      const lock = new RWLock();
      let hookCallCount = 0;

      lock.onWriteError(async () => {
        hookCallCount++;
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          await lock.write(SYSTEM_FRAME, async () => {
            throw new Error('inner fail');
          });
        }),
      ).rejects.toThrow();
      // Should fire once (outermost only), not twice
      expect(hookCallCount).toBe(1);
    });

    it('should fire onWriteError when afterWrite hook throws', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      lock.onAfterWrite(async () => {
        log.push('afterWrite');
        throw new Error('commit failed');
      });

      lock.onWriteError(async () => {
        log.push('errorHook');
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          log.push('write');
        }),
      ).rejects.toThrow();

      expect(log).toEqual(['write', 'afterWrite', 'errorHook']);
    });

    it('should pass the error object to onWriteError hooks', async () => {
      const lock = new RWLock();
      let receivedError: unknown;

      lock.onWriteError(async (error) => {
        receivedError = error;
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('specific error');
        }),
      ).rejects.toThrow();

      expect(receivedError).toBeInstanceOf(Error);
      expect((receivedError as Error).message).toBe('specific error');
    });

    it('should run multiple onWriteError hooks in order', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      lock.onWriteError(async () => {
        log.push('hook1');
      });
      lock.onWriteError(async () => {
        log.push('hook2');
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('fail');
        }),
      ).rejects.toThrow();

      expect(log).toEqual(['hook1', 'hook2']);
    });
  });

  describe('hook deadlock prevention', () => {
    it('should not deadlock when onAfterWrite hook acquires write lock', async () => {
      const lock = new RWLock();
      const hookDone = deferred();

      lock.onAfterWrite(async () => {
        await lock.write(SYSTEM_FRAME, async () => {
          hookDone.resolve();
        });
      });

      await lock.write(SYSTEM_FRAME, async () => {});
      await hookDone.promise;
    });

    it('should not deadlock when onAfterWrite hook acquires read lock', async () => {
      const lock = new RWLock();
      const hookDone = deferred();

      lock.onAfterWrite(async () => {
        await lock.read(async () => {
          hookDone.resolve();
        });
      });

      await lock.write(SYSTEM_FRAME, async () => {});
      await hookDone.promise;
    });

    it('should not deadlock when onWriteError hook acquires write lock', async () => {
      const lock = new RWLock();
      const hookDone = deferred();

      lock.onWriteError(async () => {
        await lock.write(SYSTEM_FRAME, async () => {
          hookDone.resolve();
        });
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('fail');
        }),
      ).rejects.toThrow();
      await hookDone.promise;
    });

    it('should not deadlock when onWriteError hook acquires read lock', async () => {
      const lock = new RWLock();
      const hookDone = deferred();

      lock.onWriteError(async () => {
        await lock.read(async () => {
          hookDone.resolve();
        });
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          throw new Error('fail');
        }),
      ).rejects.toThrow();

      await hookDone.promise;
    });
  });

  describe('@read and @write decorators', () => {
    it('should wrap methods with read lock', async () => {
      const lock = new RWLock();

      class TestCmd {
        checkout = { lock };

        @read
        async doRead(): Promise<string> {
          return 'read-result';
        }
      }

      const cmd = new TestCmd();
      const result = await cmd.doRead();
      expect(result).toBe('read-result');
    });

    it('should wrap methods with write lock', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      lock.onAfterWrite(async () => {
        log.push('hook');
      });

      class TestCmd {
        checkout = { lock };

        @write()
        async doWrite(): Promise<void> {
          log.push('write');
        }
      }

      const cmd = new TestCmd();
      await lock.write(SYSTEM_FRAME, () => cmd.doWrite());
      expect(log).toEqual(['write', 'hook']);
    });

    it('should set commit message from factory', async () => {
      const lock = new RWLock();
      let capturedMessage: string | undefined;

      lock.onAfterWrite(async (tx) => {
        capturedMessage = tx.message;
      });

      class TestCmd {
        checkout = { lock };

        @write((n: string) => `Create thing ${n}`)
        async createThing(name: string): Promise<void> {
          void name;
        }
      }

      const cmd = new TestCmd();
      await lock.write(SYSTEM_FRAME, () => cmd.createThing('foo'));
      expect(capturedMessage).toBe('Create thing foo');
    });

    it('should pass all args to the factory', async () => {
      const lock = new RWLock();
      let capturedMessage: string | undefined;

      lock.onAfterWrite(async (tx) => {
        capturedMessage = tx.message;
      });

      class TestCmd {
        checkout = { lock };

        @write((src: string, dst: string) => `Move ${src} to ${dst}`)
        async move(src: string, dst: string): Promise<void> {
          void src;
          void dst;
        }
      }

      const cmd = new TestCmd();
      await lock.write(SYSTEM_FRAME, () => cmd.move('a', 'b'));
      expect(capturedMessage).toBe('Move a to b');
    });

    it('should not override an already-set commit message', async () => {
      const lock = new RWLock();
      let capturedMessage: string | undefined;

      lock.onAfterWrite(async (tx) => {
        capturedMessage = tx.message;
      });

      class TestCmd {
        checkout = { lock };

        @write(() => 'inner message')
        async inner(): Promise<void> {}

        @write(() => 'outer message')
        async outer(): Promise<void> {
          await this.inner();
        }
      }

      const cmd = new TestCmd();
      await lock.write(SYSTEM_FRAME, () => cmd.outer());
      expect(capturedMessage).toBe('outer message');
    });

    it('should serialize decorated writes', async () => {
      const lock = new RWLock();
      const log: string[] = [];

      const entered = deferred();
      const proceed = deferred();

      class TestCmd {
        checkout = { lock };

        @write()
        async slowWrite(): Promise<void> {
          log.push('slow-start');
          entered.resolve();
          await proceed.promise;
          log.push('slow-end');
        }

        @write()
        async fastWrite(): Promise<void> {
          log.push('fast-start');
          log.push('fast-end');
        }
      }

      const cmd = new TestCmd();
      const p1 = lock.write(SYSTEM_FRAME, () => cmd.slowWrite());

      await entered.promise;

      const p2 = lock.write(SYSTEM_FRAME, () => cmd.fastWrite());
      proceed.resolve();
      await Promise.all([p1, p2]);

      expect(log.indexOf('slow-end')).toBeLessThan(log.indexOf('fast-start'));
    });
  });

  describe('transaction record', () => {
    it('shares one record across nested writes and hands it to the hooks', async () => {
      const lock = new RWLock();
      const seen: (TxRecord | undefined)[] = [];
      lock.onAfterWrite(async (tx) => {
        seen.push(tx);
      });

      const frame = {
        actor: { kind: 'user', id: 'u1', name: 'U' },
        identity: { name: 'U', email: 'u@example.com' },
      } as const;
      await runWithCommitContext({ message: 'Outer' }, () =>
        lock.write(frame, async () => {
          seen.push(lock.currentTx());
          await runWithCommitContext({ message: 'Inner' }, () =>
            lock.write(async () => {
              seen.push(lock.currentTx());
            }),
          );
        }),
      );

      expect(seen).toHaveLength(3);
      expect(new Set(seen).size).toBe(1);
      expect(seen[0]).toMatchObject({
        actor: { kind: 'user', id: 'u1' },
        identity: { name: 'U', email: 'u@example.com' },
        message: 'Outer',
      });
    });

    it('defaults to the system actor and leaves the author to git', async () => {
      const lock = new RWLock();
      const tx = await lock.write(SYSTEM_FRAME, async () => lock.currentTx());
      expect(tx?.actor).toEqual({
        kind: 'system',
        id: 'cyberismo',
        name: 'Cyberismo Bot',
      });
      expect(tx?.identity).toBeUndefined();
    });

    it('refuses an outermost write without an actor', async () => {
      const lock = new RWLock();
      const hooks: string[] = [];
      lock.onAfterWrite(async () => {
        hooks.push('after');
      });
      lock.onWriteError(async () => {
        hooks.push('error');
      });
      let ran = false;

      await expect(
        lock.write(async () => {
          ran = true;
        }),
      ).rejects.toBeInstanceOf(MissingActorError);
      expect(ran).toBe(false);
      expect(hooks).toEqual([]);
      // The refusal left the lock free.
      expect(await lock.write(SYSTEM_FRAME, async () => 'ok')).toBe('ok');
    });

    it('refuses a legacy @write called without a handle frame', async () => {
      const lock = new RWLock();
      let ran = false;
      class Legacy {
        checkout = { lock };

        @write(() => 'Legacy write')
        async change(): Promise<void> {
          ran = true;
        }
      }

      await expect(new Legacy().change()).rejects.toBeInstanceOf(
        MissingActorError,
      );
      expect(ran).toBe(false);
    });

    it('takes the first message a nested write supplies', async () => {
      const lock = new RWLock();
      let message: string | undefined;
      lock.onAfterWrite(async (tx) => {
        message = tx.message;
      });

      await lock.write(SYSTEM_FRAME, () =>
        runWithCommitContext({ message: 'First' }, () =>
          lock.write(async () => {
            await runWithCommitContext({ message: 'Second' }, () =>
              lock.write(async () => {}),
            );
          }),
        ),
      );

      expect(message).toBe('First');
    });

    it('hands the record to the error hooks', async () => {
      const lock = new RWLock();
      let inside: TxRecord | undefined;
      let failed: TxRecord | undefined;
      lock.onWriteError(async (_error, tx) => {
        failed = tx;
      });

      await expect(
        lock.write(SYSTEM_FRAME, async () => {
          inside = lock.currentTx();
          throw new Error('fail');
        }),
      ).rejects.toThrow('fail');

      expect(failed).toBeDefined();
      expect(failed).toBe(inside);
    });

    it('takes its time from the commit context, and the time now otherwise', async () => {
      const lock = new RWLock();
      const at = new Date('2026-01-02T03:04:05.678Z');

      const forced = await runWithCommitContext({ at }, () =>
        lock.write(SYSTEM_FRAME, async () => lock.currentTx()!),
      );
      const before = Date.now();
      const current = await lock.write(SYSTEM_FRAME, async () =>
        lock.currentTx(),
      );

      expect(forced.at).toEqual(at);
      expect(forced.at).not.toBe(at);
      expect(forced.ops).toEqual([]);
      expect(current!.at.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('freezes the clock at its time for the write and its hooks', async () => {
      const lock = new RWLock();
      const seen: (Date | undefined)[] = [];
      lock.onAfterWrite(async () => {
        seen.push(now());
      });
      lock.onWriteError(async () => {
        seen.push(now());
      });
      lock.onReleased(() => seen.push(frozenTime()));
      const at = new Date('2026-01-02T03:04:05.678Z');

      await runWithCommitContext({ at }, () =>
        lock.write(SYSTEM_FRAME, async () => {
          seen.push(now());
          await new Promise((resolve) => setTimeout(resolve, 5));
          await lock.write(async () => {
            seen.push(now());
          });
        }),
      );
      await expect(
        runWithCommitContext({ at }, () =>
          lock.write(SYSTEM_FRAME, async () => {
            throw new Error('fail');
          }),
        ),
      ).rejects.toThrow('fail');

      // Released outside the write's time.
      expect(seen).toEqual([at, at, at, undefined, at, undefined]);
      expect(frozenTime()).toBeUndefined();
    });

    it('is gone after release, also for leaked continuations', async () => {
      const lock = new RWLock();
      const leaked = deferred<TxRecord | undefined>();

      await lock.write(SYSTEM_FRAME, async () => {
        setTimeout(() => leaked.resolve(lock.currentTx()), 0);
      });

      expect(lock.currentTx()).toBeUndefined();
      expect(await leaked.promise).toBeUndefined();
    });
  });
});
