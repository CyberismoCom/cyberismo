// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  getCommitContext,
  outsideCommitContext,
  runWithDefaultCommitMessage,
} from './commit-context.js';
import { MissingActorError } from '../../shared/exceptions/index.js';
import { runAt } from '../../shared/utils/clock.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { tagMethod } from '../../shared/utils/method-tags.js';
import { createTxRecord, type TxRecord, type WriteFrame } from './tx-record.js';

interface LockContext {
  mode: 'read' | 'write';
  active: boolean;
  /** Record of the outermost write; shared by the writes nested in it. */
  tx?: TxRecord;
}

/**
 * Promise-based read-write lock with writer priority and reentrancy.
 *
 * - Multiple concurrent readers are allowed.
 * - Writers get exclusive access.
 * - Writer-priority: new readers block when a writer is waiting.
 * - Reentrancy via AsyncLocalStorage: nested lock calls within the same
 *   async context are no-ops.
 * - After-write hooks fire after the outermost write completes successfully.
 * - The outermost write needs a WriteFrame and creates a TxRecord from it;
 *   nested writes join that record. The hooks receive it.
 * - Release hooks get the record after the outermost write has released the
 *   lock, whatever its outcome.
 * - The outermost write, its after-write and its error hooks run with the
 *   clock frozen at the record's time.
 */
export class RWLock {
  private readers = 0;
  private writer = false;
  private readerQueue: (() => void)[] = [];
  private writerQueue: (() => void)[] = [];
  private context = new AsyncLocalStorage<LockContext>();
  private afterWriteHooks: ((tx: TxRecord) => Promise<void>)[] = [];
  private writeErrorHooks: ((error: unknown, tx: TxRecord) => Promise<void>)[] =
    [];
  private releaseHooks: ((tx: TxRecord) => void)[] = [];
  private readonly logger;

  /**
   * @param name Name in the logs.
   * @param admit Called, and awaited, when an outermost read or write has
   *   the lock, before it runs and before a write has its record; throwing
   *   refuses it, and no hook runs. A write passes its frame.
   */
  constructor(
    private readonly name: string = 'RWLock',
    private readonly admit: (
      mode: 'read' | 'write',
      frame?: WriteFrame,
    ) => void | Promise<void> = () => {},
  ) {
    this.logger = getChildLogger({ module: 'RWLock', name });
  }

  /**
   * Register a callback that fires after the outermost write completes
   * successfully. Hooks run while still holding the write lock.
   */
  onAfterWrite(hook: (tx: TxRecord) => Promise<void>): void {
    this.afterWriteHooks.push(hook);
  }

  /**
   * Register a callback that fires when the outermost write fails.
   * Hooks run while still holding the write lock.
   */
  onWriteError(hook: (error: unknown, tx: TxRecord) => Promise<void>): void {
    this.writeErrorHooks.push(hook);
  }

  /**
   * Register a callback that fires after the outermost write has released
   * the lock, outside its context, whether the write succeeded or not.
   * Hooks run synchronously; a hook's error is logged and swallowed.
   */
  onReleased(hook: (tx: TxRecord) => void): void {
    this.releaseHooks.push(hook);
  }

  /** True when no read or write runs or waits. */
  isIdle(): boolean {
    return (
      this.readers === 0 &&
      !this.writer &&
      this.readerQueue.length === 0 &&
      this.writerQueue.length === 0
    );
  }

  /** Record of the write being run in this async context, if any. */
  currentTx(): TxRecord | undefined {
    const current = this.context.getStore();
    return current?.active ? current.tx : undefined;
  }

  /**
   * Execute `fn` under a read lock. Concurrent readers are allowed.
   * If already inside a read or write context, just runs fn directly.
   */
  async read<T>(fn: () => Promise<T>): Promise<T> {
    const current = this.context.getStore();
    if (current?.active) {
      return fn();
    }

    await this.acquireRead();
    try {
      await this.admit('read');
    } catch (error) {
      this.releaseRead();
      throw error;
    }
    const ctx: LockContext = { mode: 'read', active: true };
    try {
      return await this.context.run(ctx, fn);
    } finally {
      ctx.active = false;
      this.releaseRead();
    }
  }

  /**
   * Execute `fn` under an exclusive write lock.
   * If already inside a write context, joins it: runs the frame's check, if
   * it has one, then fn directly (no hooks), and gives the record the
   * commit message if it has none yet.
   * @param frame Actor of the write; required unless the write is nested.
   * @throws MissingActorError when an outermost write has no frame.
   */
  async write<T>(fn: () => Promise<T>): Promise<T>;
  async write<T>(frame: WriteFrame, fn: () => Promise<T>): Promise<T>;
  async write<T>(
    frameOrFn: WriteFrame | (() => Promise<T>),
    maybeFn?: () => Promise<T>,
  ): Promise<T> {
    const [frame, fn] =
      typeof frameOrFn === 'function'
        ? [undefined, frameOrFn]
        : [frameOrFn, maybeFn!];
    const current = this.context.getStore();
    if (current?.active && current.mode === 'write') {
      current.tx!.message ??= getCommitContext().message;
      try {
        await frame?.check?.();
      } catch (error) {
        if (error instanceof Object) refusals.add(error);
        throw error;
      }
      return fn();
    }
    if (current?.active && current.mode === 'read') {
      throw new Error('Cannot acquire write lock while holding read lock');
    }
    if (!frame) {
      throw new MissingActorError();
    }

    await this.acquireWrite();
    try {
      await this.admit('write', frame);
      await frame.check?.();
    } catch (error) {
      this.releaseWrite();
      throw error;
    }
    const { message, at, timeZone } = getCommitContext();
    const tx = createTxRecord(frame, message, at, timeZone);
    const ctx: LockContext = { mode: 'write', active: true, tx };
    try {
      return await runAt(tx.at, tx.timeZone, async () => {
        try {
          const result = await this.context.run(ctx, fn);
          // Fire after-write hooks while still holding the lock
          for (const hook of this.afterWriteHooks) {
            await this.context.run(ctx, () => hook(tx));
          }
          return result;
        } catch (error) {
          // Run rollback hooks on error (outermost write only)
          for (const hook of this.writeErrorHooks) {
            await this.context.run(ctx, () => hook(error, tx));
          }
          throw error;
        }
      });
    } finally {
      ctx.active = false;
      this.releaseWrite();
      // releaseWrite() hands the lock to the next queued writer, but that
      // writer resumes on a later microtask. Running the hooks synchronously
      // here keeps their order the order of the writes; awaiting would not.
      // Outside the writer's commit context, so a hook's own write does not
      // take the writer's message.
      outsideCommitContext(() => {
        for (const hook of this.releaseHooks) {
          try {
            hook(tx);
          } catch (error) {
            this.logger.error({ error }, 'release hook failed');
          }
        }
      });
    }
  }

  /**
   * Executes `fn` with exclusive access once the running reads and writes
   * have ended, as no write: no record, no hooks, no admission check. For
   * work on the guarded object itself that takes no lock.
   * @throws inside a read or write, which it would wait for forever.
   */
  async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.context.getStore()?.active) {
      throw new Error(
        'Cannot wait for exclusive access while holding the lock',
      );
    }
    await this.acquireWrite();
    try {
      return await fn();
    } finally {
      this.releaseWrite();
    }
  }

  private acquireRead(): Promise<void> {
    if (!this.writer && this.writerQueue.length === 0) {
      this.readers++;
      this.logger.trace({ readers: this.readers }, 'read lock acquired');
      return Promise.resolve();
    }
    this.logger.debug(
      {
        readers: this.readers,
        writer: this.writer,
        writerQueueDepth: this.writerQueue.length,
        readerQueueDepth: this.readerQueue.length,
      },
      'read lock queued (writer active or pending)',
    );
    return new Promise<void>((resolve) => {
      this.readerQueue.push(() => {
        this.readers++;
        this.logger.debug(
          {
            readers: this.readers,
            writerQueueDepth: this.writerQueue.length,
            readerQueueDepth: this.readerQueue.length,
          },
          'read lock acquired after wait',
        );
        resolve();
      });
    });
  }

  private releaseRead(): void {
    this.readers--;
    this.logger.trace(
      {
        readers: this.readers,
        writerQueueDepth: this.writerQueue.length,
        readerQueueDepth: this.readerQueue.length,
      },
      'read lock released',
    );
    if (this.readers === 0 && this.writerQueue.length > 0) {
      const next = this.writerQueue.shift()!;
      next();
    }
  }

  private acquireWrite(): Promise<void> {
    if (!this.writer && this.readers === 0) {
      this.writer = true;
      this.logger.trace(
        {
          readers: this.readers,
          writerQueueDepth: this.writerQueue.length,
          readerQueueDepth: this.readerQueue.length,
        },
        'write lock acquired',
      );
      return Promise.resolve();
    }
    this.logger.debug(
      {
        readers: this.readers,
        writer: this.writer,
        writerQueueDepth: this.writerQueue.length,
        readerQueueDepth: this.readerQueue.length,
      },
      `write lock queued (readers: ${this.readers}, writer active: ${this.writer})`,
    );
    return new Promise<void>((resolve) => {
      this.writerQueue.push(() => {
        this.writer = true;
        this.logger.debug(
          {
            readers: this.readers,
            writerQueueDepth: this.writerQueue.length,
            readerQueueDepth: this.readerQueue.length,
          },
          'write lock acquired after wait',
        );
        resolve();
      });
    });
  }

  private releaseWrite(): void {
    this.writer = false;
    this.logger.trace(
      {
        readers: this.readers,
        writerQueueDepth: this.writerQueue.length,
        readerQueueDepth: this.readerQueue.length,
      },
      'write lock released',
    );
    if (this.writerQueue.length > 0) {
      const next = this.writerQueue.shift()!;
      next();
    } else {
      // Wake ALL waiting readers
      const readers = this.readerQueue.splice(0);
      for (const wake of readers) {
        wake();
      }
    }
  }
}

// Errors of the checks of nested writes: those writes did nothing.
const refusals = new WeakSet<object>();

/**
 * Whether a write failed with the refusal of a write nested in it, by the
 * nested write's check: the nested write did nothing. Whether the outer
 * write did anything before is for its record to tell.
 */
export function refusedNested(error: unknown): boolean {
  return error instanceof Object && refusals.has(error);
}

// Helper to access the lock from a command instance via its `checkout` property.
function getLock(instance: object): RWLock {
  const lock = (instance as { checkout?: { lock?: RWLock } }).checkout?.lock;
  if (!lock) {
    throw new Error(
      '@read/@write decorator: instance.checkout.lock is not defined. ' +
        'Ensure the class has a `checkout` property with `lock: RWLock`.',
    );
  }
  return lock;
}

/**
 * A Helper decorator built for commands that automatically handles using a read lock
 */
export function read<This extends object, Args extends unknown[], Return>(
  target: (this: This, ...args: Args) => Promise<Return>,
): (this: This, ...args: Args) => Promise<Return> {
  return function (this: This, ...args: Args): Promise<Return> {
    return getLock(this).read(() => target.call(this, ...args));
  };
}

// An API class, or a command made for a handle, carries its actor and identity.
function handleFrame(instance: object): WriteFrame | undefined {
  const { actor, identity } = instance as Partial<WriteFrame>;
  return actor ? { actor, identity } : undefined;
}

/** Tag of a method that the write decorator wraps; see methodTags(). */
export const WRITE = Symbol('write');

/** What a write decorator checks before the method runs. */
export interface WriteOptions<This> {
  /**
   * Refuses the call by throwing. Runs as the write's admission check
   * (see WriteFrame.check), so that a refusal runs no hook; inside another
   * write, it runs first thing in that write. Only for a class with an
   * actor (an API class, or a command made for a handle): the check goes
   * with the write's frame.
   */
  check?: (instance: This) => Promise<void>;
}

/**
 * A Helper decorator built for commands that automatically handles using a write lock.
 *
 * Two forms:
 * - `@write()`: just acquires the write lock, no commit message (for wrapper methods)
 * - `@write((param) => \`Do ${param}\`)`: acquires the write lock and sets a default commit message
 *
 * With `options.check`, the write is refused at its admission when the
 * check throws.
 */
export function write<This extends object, Args extends unknown[], Return>(): (
  target: (this: This, ...args: Args) => Promise<Return>,
) => (this: This, ...args: Args) => Promise<Return>;

export function write<This extends object, Args extends unknown[], Return>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  message: (...args: any[]) => string,
  options?: WriteOptions<This>,
): (
  target: (this: This, ...args: Args) => Promise<Return>,
) => (this: This, ...args: Args) => Promise<Return>;

export function write(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  message?: (...args: any[]) => string,
  options?: WriteOptions<object>,
): unknown {
  return function (target: (...args: unknown[]) => Promise<unknown>) {
    const wrapper = function (this: object, ...args: unknown[]) {
      const run = () => {
        const fn = () => target.call(this, ...args);
        const frame = handleFrame(this);
        if (!frame) {
          if (options?.check) {
            throw new Error('@write: a check needs a class with an actor');
          }
          return getLock(this).write(fn);
        }
        const check = options?.check && (() => options.check!(this));
        return getLock(this).write({ ...frame, check }, fn);
      };
      if (!message) {
        return run();
      }
      const label = message(...args);
      return runWithDefaultCommitMessage(label, run);
    };
    tagMethod(wrapper, target, WRITE);
    return wrapper;
  };
}
