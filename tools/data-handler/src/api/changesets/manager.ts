// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  ChangeSetActivity,
  ChangeSetInfo,
  ChangeSetLifecycleAction,
  ChangeSetLifecycleEvent,
  QuestionId,
  StopChoice,
  UnrecordedEdits,
  UpdateProgress,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSetPool } from '../directory/change-set-pool.js';
import type { WorkspaceOptions } from '../workspace.js';
import {
  changeSetBranch,
  ChangeSetStore,
  isChangeSetId,
  type ChangeSetRecord,
} from '../../infra/changesets/store.js';
import { GitHistory } from '../../infra/git/git-history.js';
import { GitManager } from '../../infra/git/git-manager.js';
import {
  GitRepository,
  MIN_GIT_VERSION,
} from '../../infra/git/git-repository.js';
import { changeSetWorktreeFolder } from '../../infra/paths/changeset-dir.js';
import { SYSTEM_ACTOR } from '../../infra/tx/tx-record.js';
import { readJsonFile } from '../../shared/utils/json.js';
import {
  ChangeSetBusyError,
  ChangeSetClosedError,
  ChangeSetNotFoundError,
  DHValidationError,
  WorkspaceDisposedError,
} from '../../shared/exceptions/index.js';
import { isInside, pathExists } from '../../shared/utils/file-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { generateRandomString } from '../../shared/utils/random.js';
import type { ChangeSetBinding } from '../../state/checkout/change-set-binding.js';
import { Checkout } from '../../state/checkout/checkout.js';
import { checkedSteps, rebuild, type CheckedSteps } from './rebuild.js';
import {
  ensureWorktree,
  recoverRebuild,
  type RecoveryContext,
} from './recovery.js';
import { finishClosing, retire, type RetireContext } from './retire.js';

const BRANCHES = `refs/heads/${changeSetBranch('')}`;

// The 'updating' events of one update are this far apart at least, in
// milliseconds.
const PROGRESS_MS = 250;

/** What the changesets of a directory's projects share. */
export interface ChangeSetSettings {
  /** The directory's open changeset checkouts. */
  pool: ChangeSetPool;
  /** Folder for changeset worktrees, checked and real. */
  dir: string;
  /** Options of the directory's checkouts. */
  checkoutOptions?: WorkspaceOptions;
  /** Whether changeset checkouts push their writes, when the project's do. */
  autopush: boolean;
}

/** A project's changesets, or why it cannot have them. */
export type ChangeSetAvailability =
  { manager: ChangeSetManager } | { reason: string };

/** Receives the lifecycle events of a project's changesets. */
export type ChangeSetLifecycleListener = (
  event: ChangeSetLifecycleEvent,
) => void;

/**
 * What binds a checkout to an open changeset: its step files, and no
 * rebuild running.
 */
export function changeSetBinding(
  store: ChangeSetStore,
  id: string,
): ChangeSetBinding {
  return { id, journal: store.journal(id), rebuilding: false };
}

/**
 * The changesets of one project, for every actor: starts, lists, activates,
 * opens and closes them. Each changeset is a branch, checked out in a
 * worktree of its own; the project's main checkout is not touched. The
 * store's records say what exists; management writes take turns per
 * project.
 */
export class ChangeSetManager {
  /** `<commonDir>#<pathInRepo>`: the project, whatever its prefix. */
  public readonly key: string;
  private readonly listeners = new Set<ChangeSetLifecycleListener>();
  private readonly stopListening: () => void;
  // The changesets whose rebuild runs in this process, with how far it is
  private readonly running = new Map<string, UpdateProgress | undefined>();
  // When each running rebuild last told how far it is
  private readonly told = new Map<string, number>();
  private readonly logger = getChildLogger({ module: 'ChangeSetManager' });

  private constructor(
    private readonly main: Checkout,
    private readonly settings: ChangeSetSettings,
    private readonly repository: GitRepository,
    private readonly history: GitHistory,
    private readonly store: ChangeSetStore,
    private readonly commonDir: string,
    private readonly pathInRepo: string,
  ) {
    this.key = `${commonDir}#${pathInRepo}`;
    const prefix = `${this.key}#`;
    this.stopListening = settings.pool.onClosed((key) => {
      if (key.startsWith(prefix)) {
        this.emit('closed', key.slice(prefix.length), SYSTEM_ACTOR);
      }
    });
  }

  /**
   * The changesets of the project that `main` checks out, if it can have
   * them: it is in a git repository of its own that has a commit, git is
   * new enough, and the folder for worktrees is outside the repository.
   * @param main The project's main checkout.
   * @param settings What the directory's changesets share.
   * @returns the manager; or why there is none, in words that hold no paths.
   */
  public static async create(
    main: Checkout,
    settings: ChangeSetSettings,
  ): Promise<ChangeSetAvailability> {
    const version = await GitRepository.gitVersion();
    if (!GitRepository.isSupportedVersion(version)) {
      return {
        reason: `Changesets need git ${MIN_GIT_VERSION} or newer; this system has ${version}`,
      };
    }
    const repository = new GitRepository(main.basePath);
    const history = new GitHistory(main.basePath);
    if (!(await main.git.isRepo())) {
      return { reason: 'The project is not in a git repository' };
    }
    if (await repository.isIgnored()) {
      return { reason: 'The git repository the project is in ignores it' };
    }
    try {
      await history.headCommit();
    } catch {
      return { reason: 'The git repository of the project has no commit' };
    }
    if (isInside(settings.dir, await repository.showToplevel())) {
      return {
        reason:
          'The changeset folder is inside the git repository of the project',
      };
    }
    const commonDir = await repository.commonDir();
    const pathInRepo = await repository.pathInRepo();
    return {
      manager: new ChangeSetManager(
        main,
        settings,
        repository,
        history,
        ChangeSetStore.of(commonDir, pathInRepo),
        commonDir,
        pathInRepo,
      ),
    };
  }

  /** Closes the project's open changesets, and stops following the pool. */
  public async dispose(): Promise<void> {
    try {
      await this.settings.pool.evictProject(this.key);
    } finally {
      this.stopListening();
    }
  }

  /**
   * The changesets, as `actor` sees them, oldest first.
   * @param includeClosed Also list merged and discarded ones.
   */
  public async list(
    actor: ActorRef,
    includeClosed: boolean,
  ): Promise<ChangeSetInfo[]> {
    const records = (await this.store.records()).filter(
      (record) => includeClosed || record.status === 'active',
    );
    if (records.length === 0) {
      return [];
    }
    const active = await this.activeIdOf(actor);
    const head = await this.history.headCommit();
    const infos: ChangeSetInfo[] = [];
    for (const record of records) {
      infos.push(await this.infoOf(record, active, head));
    }
    return infos;
  }

  /**
   * One changeset, as `actor` sees it, whether open or closed.
   * @throws ChangeSetNotFoundError if the project has no such changeset.
   */
  public async get(actor: ActorRef, id: string): Promise<ChangeSetInfo> {
    const record = await this.recordOf(id);
    return this.infoOf(
      record,
      await this.activeIdOf(actor),
      await this.history.headCommit(),
    );
  }

  /**
   * The changeset that `actor` works in: the one they activated, while it
   * is open. A user and their agents share one; a connector or the system
   * always works in the project.
   * @returns undefined when the actor works in the project.
   */
  public async activeOf(actor: ActorRef): Promise<ChangeSetRecord | undefined> {
    const id = await this.activeIdOf(actor);
    return id === undefined ? undefined : this.store.record(id);
  }

  /** The active changeset of `actor`, as they see it. */
  public async active(actor: ActorRef): Promise<ChangeSetInfo | undefined> {
    const record = await this.activeOf(actor);
    return record
      ? this.infoOf(record, record.id, await this.history.headCommit())
      : undefined;
  }

  /**
   * Makes an open changeset the one `actor` works in; anyone's will do.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public async activate(actor: ActorRef, id: string): Promise<void> {
    await this.store.serially(async () => {
      await this.openRecordOf(id);
      const active = await this.store.active();
      active[actor.id] = id;
      await this.store.saveActive(active);
    });
    this.emit('activated', id, actor);
  }

  /** Has `actor` work in the project again. */
  public async deactivate(actor: ActorRef): Promise<void> {
    const id = await this.store.serially(async () => {
      const active = await this.store.active();
      const was = active[actor.id];
      if (was !== undefined) {
        delete active[actor.id];
        await this.store.saveActive(active);
      }
      return was;
    });
    if (id !== undefined) {
      this.emit('deactivated', id, actor);
    }
  }

  /**
   * Starts a changeset from the project's last commit. When the project
   * does not commit its writes, its changes that are not committed are
   * committed first, as the system, so that the changeset starts from them.
   * @param actor Who starts it; its owner.
   * @param title What it is for.
   * @param activate Also make it the one `actor` works in.
   */
  public async start(
    actor: ActorRef,
    title: string,
    activate: boolean,
  ): Promise<ChangeSetInfo> {
    const trimmed = title.trim();
    if (trimmed === '') {
      throw new DHValidationError('A changeset needs a title');
    }
    const record = await this.store.serially(async () => {
      const id = await this.unusedId();
      const branch = changeSetBranch(id);
      // Under the project's write lock, taken after the store's turn and
      // never the other way round: a write of the project, such as a rename
      // that refuses while changesets are open, runs wholly before the base
      // is read or wholly after the record is saved. The lock does not
      // refuse a project that was closed, as its writes do.
      const record = await this.main.lock.exclusive(async () => {
        if (this.main.disposed) {
          throw new WorkspaceDisposedError();
        }
        await this.commitProjectChanges();
        const record: ChangeSetRecord = {
          v: 1,
          id,
          title: trimmed,
          owner: actor,
          created: new Date().toISOString(),
          branch,
          base: await this.history.headCommit(),
          status: 'active',
        };
        await this.store.saveRecord(record);
        return record;
      });
      const { base } = record;
      try {
        await this.repository.updateRef(`refs/heads/${branch}`, base, '');
        await this.repository.addWorktree(
          this.configuredWorktree(id),
          branch,
          undefined,
          this.pathInRepo,
        );
      } catch (error) {
        await this.abandon(record, actor);
        throw error;
      }
      if (activate) {
        const active = await this.store.active();
        active[actor.id] = id;
        await this.store.saveActive(active);
      }
      return record;
    });
    this.emit('started', record.id, actor);
    if (activate) {
      this.emit('activated', record.id, actor);
    }
    return this.infoOf(record, activate ? record.id : undefined, record.base);
  }

  /**
   * Closes a changeset without merging it. Writes that run on it end
   * first. Its work stays recoverable from the archive ref
   * `refs/cyberismo/changesets/discarded/<id>`.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   */
  public async discard(actor: ActorRef, id: string): Promise<void> {
    await this.store.serially(async () => {
      await this.reconcile(id);
      const record = await this.openRecordOf(id);
      if (this.store.hasRebuild(id)) {
        throw new ChangeSetBusyError(id, 'update');
      }
      // Nothing opens the changeset meanwhile, and the writes on it end
      // before its branch head is archived: none is lost.
      await this.settings.pool.whileClosing(
        this.poolKey(id),
        () => new ChangeSetBusyError(id, 'discard'),
        async (checkout) => {
          const release = await this.hold(checkout, id, 'discard');
          try {
            await retire(this.retireContext, {
              ...record,
              status: 'discarded',
              discarded: { at: new Date().toISOString(), by: actor },
            });
          } finally {
            release();
          }
        },
      );
    });
    this.emit('discarded', id, actor);
  }

  /**
   * Updates a changeset with what the project has now: rebuilds it onto the
   * project's last commit, making its steps again there. When the project
   * does not commit its writes, its changes that are not committed are
   * committed first, as the system. What the project changed after the
   * changeset's base and the changeset changes too stops the update with
   * questions, all at once; call again with answers to them. An answer
   * holds for later calls while the project has the same value.
   * @param actor Who updates; any editor may.
   * @param id The changeset.
   * @param decisions Answers to questions, by question id.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has edits or commits
   *   that no step records.
   */
  public async update(
    actor: ActorRef,
    id: string,
    decisions: Record<QuestionId, StopChoice> = {},
  ): Promise<UpdateResult> {
    const result = await this.store.serially(async () => {
      await this.reconcile(id);
      const record = await this.openRecordOf(id);
      // Under the project's write lock, as a start reads its base
      const onto = await this.main.lock.exclusive(async () => {
        if (this.main.disposed) {
          throw new WorkspaceDisposedError();
        }
        await this.commitProjectChanges();
        return this.history.headCommit();
      });
      if (onto === record.base) {
        await this.store.saveDecisions(id, {});
        return { status: 'up-to-date' } as const;
      }
      this.running.set(id, undefined);
      try {
        const prepared = await this.prepareOldSchema(record, onto);
        const checkout = await this.acquire(id);
        return await rebuild(checkout, {
          base: record.base,
          onto,
          mode: 'update',
          actor,
          decisions,
          store: this.store,
          main: this.main,
          onProgress: (progress) => this.tell(id, actor, progress),
          push: this.pushes,
          ...(prepared && { prepared }),
        });
      } finally {
        this.running.delete(id);
        this.told.delete(id);
      }
    });
    if (result.status === 'updated') {
      this.emit('updated', id, actor);
    } else if (result.status !== 'up-to-date') {
      this.emit('stopped', id, actor);
    }
    return result;
  }

  /**
   * Cancels an update that stopped with questions: forgets the answers
   * given so far. The changeset is as it was before the update already.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public async cancelUpdate(actor: ActorRef, id: string): Promise<void> {
    await this.store.serially(async () => {
      await this.reconcile(id);
      await this.openRecordOf(id);
      await this.store.saveDecisions(id, {});
    });
    this.emit('stopped', id, actor);
  }

  /**
   * Drops the changes of a changeset that were not made through
   * Cyberismo: edits in its worktree, and the commits on its branch after
   * the last one that a step records. Writes that run on it end first.
   * The error that refused them lists the files and commits, so their
   * content can be rescued first.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   */
  public async dropUnrecorded(actor: ActorRef, id: string): Promise<void> {
    const checkout = await this.store.serially(async () => {
      await this.reconcile(id);
      const record = await this.openRecordOf(id);
      const path = join(
        await ensureWorktree(await this.recoveryContext(id), record),
        this.pathInRepo,
      );
      const open = this.settings.pool.peek(this.poolKey(id));
      const checkout = open && !open.disposed ? open : undefined;
      const release = await this.hold(checkout, id, 'update');
      try {
        const drop = () => this.dropUnrecordedIn(record, path);
        if (checkout) {
          await checkout.lock.exclusive(async () => {
            await drop();
            await checkout.reload();
          });
        } else {
          await drop();
        }
      } finally {
        release();
      }
      return checkout;
    });
    // Its listeners read it again
    await checkout?.lock.write({ actor }, async () => {
      checkout.lock.currentTx()!.cause = 'update';
    });
  }

  // Puts the worktree back on the branch without its edits, and the branch
  // back on its last commit that a step records.
  private async dropUnrecordedIn(record: ChangeSetRecord, path: string) {
    const git = new GitManager(path);
    const history = new GitHistory(path);
    const journal = this.store.journal(record.id);
    await git.forceCheckout(record.branch);
    const head = await history.resolveRef(record.branch);
    let last = record.base;
    if (await history.isAncestor(record.base, head)) {
      const outside = new Set(
        await history.commitsOutsideProject(record.base, head),
      );
      for (const commit of await history.commits(record.base, head)) {
        if (outside.has(commit) || !(await journal.step(commit))) {
          break;
        }
        last = commit;
      }
    }
    if (last !== head) {
      this.logger.warn(
        { id: record.id, from: head, to: last },
        'Dropping commits of a changeset that no step records',
      );
      await git.resetKeep(last);
    }
    await journal.prune(await history.commits(record.base, last));
  }

  // A changeset whose worktree is on an older schema than this version
  // cannot be opened: its steps are checked and the worktree is put on the
  // project's commit, which is on the current schema, before its checkout
  // opens. The journal says so, should the update be cut short.
  private async prepareOldSchema(
    record: ChangeSetRecord,
    onto: string,
  ): Promise<CheckedSteps | undefined> {
    if (this.settings.pool.peek(this.poolKey(record.id))) {
      return undefined;
    }
    const context = await this.recoveryContext(record.id);
    const path = join(await ensureWorktree(context, record), this.pathInRepo);
    const config = await readJsonFile(
      join(path, '.cards', 'local', 'cardsConfig.json'),
    ).catch(() => undefined);
    const version = config?.schemaVersion;
    if (typeof version !== 'number' || version >= SCHEMA_VERSION) {
      return undefined;
    }
    const prepared = await checkedSteps(
      path,
      this.store.journal(record.id),
      record.id,
      record.base,
    );
    await this.store.saveRebuild(record.id, {
      v: 1,
      oldHead: prepared.head,
      base: record.base,
      onto,
      mode: 'update',
      startedAt: new Date().toISOString(),
    });
    try {
      await new GitManager(path).checkoutDetached(onto);
    } catch (error) {
      await recoverRebuild(context, record);
      throw error;
    }
    return prepared;
  }

  // Finishes or undoes a rebuild of the changeset that was cut short, unless
  // one runs. Call holding the store's turn.
  private async reconcile(id: string) {
    if (this.running.has(id) || !this.store.hasRebuild(id)) {
      return;
    }
    const record = await this.recordOf(id);
    const recovered = await recoverRebuild(
      await this.recoveryContext(id),
      record,
    );
    if (recovered) {
      this.emit(recovered, id, SYSTEM_ACTOR);
    }
  }

  private async recoveryContext(id: string): Promise<RecoveryContext> {
    const checkout = this.settings.pool.peek(this.poolKey(id));
    return {
      store: this.store,
      repository: this.repository,
      pathInRepo: this.pathInRepo,
      worktree: await this.worktreeOf(id),
      ...(checkout && { checkout }),
    };
  }

  // Tells how far an update is, a few times a second at most; the first
  // and the last steps always.
  private tell(id: string, actor: ActorRef, progress: UpdateProgress) {
    this.running.set(id, progress);
    const now = Date.now();
    const last = this.told.get(id);
    if (
      last !== undefined &&
      now - last < PROGRESS_MS &&
      progress.step + 1 < progress.steps
    ) {
      return;
    }
    this.told.set(id, now);
    this.emit('updating', id, actor, progress);
  }

  /**
   * Finishes closing the changesets that were left half closed, for
   * example by a crash during a discard, and forgets worktrees whose
   * folders are gone. An open changeset whose branch is gone is marked
   * discarded. A changeset branch without a record is left alone. A
   * changeset with a rebuild under way, or cut short, is left alone. Can
   * be repeated.
   * @returns the ids of the changesets that were tidied up.
   */
  public async cleanUp(): Promise<string[]> {
    if (!this.store.exists()) {
      return [];
    }
    return this.store.serially(async () => {
      await this.repository.pruneWorktrees();
      const worktrees = await this.repository.listWorktrees();
      const active = Object.values(await this.store.active());
      const branches = new Set(
        (await this.repository.listRefs(BRANCHES)).map((ref) =>
          ref.ref.slice('refs/heads/'.length),
        ),
      );
      const records = await this.store.records();
      const tidied: string[] = [];
      for (const record of records) {
        if (this.store.hasRebuild(record.id)) {
          continue;
        }
        const hasBranch = branches.has(record.branch);
        if (record.status === 'active') {
          if (!hasBranch) {
            this.logger.warn(
              { id: record.id },
              'The branch of a changeset is gone; marking it discarded',
            );
            await retire(this.retireContext, {
              ...record,
              status: 'discarded',
              discarded: { at: new Date().toISOString(), by: SYSTEM_ACTOR },
            });
            tidied.push(record.id);
          }
          continue;
        }
        const configured = this.configuredWorktree(record.id);
        const left =
          hasBranch ||
          active.includes(record.id) ||
          worktrees.some(
            (worktree) =>
              worktree.branch === record.branch || worktree.path === configured,
          );
        if (left) {
          await finishClosing(this.retireContext, record);
          tidied.push(record.id);
        }
      }
      const known = new Set(records.map((record) => record.branch));
      const unknown = [...branches].filter((branch) => !known.has(branch));
      if (unknown.length > 0) {
        // Another project of the repository may own them
        this.logger.debug(
          { branches: unknown },
          'Changeset branches without a record of this project are left alone',
        );
      }
      if (tidied.length > 0) {
        this.logger.info({ tidied }, 'Half-closed changesets tidied up');
      }
      return tidied;
    });
  }

  /**
   * The checkout of an open changeset, from the pool. A worktree that went
   * missing is checked out again from the changeset's branch.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public async checkout(id: string): Promise<Checkout> {
    await this.openRecordOf(id);
    // A rebuild cut short is finished or undone first; one under way here
    // is left to run
    if (this.store.hasRebuild(id) && !this.running.has(id)) {
      await this.store.serially(() => this.reconcile(id));
    }
    return this.acquire(id);
  }

  // The checkout of an open changeset, from the pool.
  private acquire(id: string): Promise<Checkout> {
    // Read again as it opens: a discard may have closed it meanwhile.
    return this.settings.pool.acquire(this.poolKey(id), async () =>
      this.openCheckout(await this.openRecordOf(id)),
    );
  }

  /**
   * Calls `listener` with each lifecycle event of the project's changesets.
   * @returns a function that removes the listener.
   */
  public subscribe(listener: ChangeSetLifecycleListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private get retireContext(): RetireContext {
    return {
      store: this.store,
      repository: this.repository,
      history: this.history,
      evict: (id) => this.settings.pool.evict(this.poolKey(id)),
      registeredWorktree: (id) => this.registeredWorktree(id),
    };
  }

  // The worktree git has of a changeset: the one with its branch checked
  // out, since the CLI and a server may use other folders, else the one in
  // the configured folder, which is where a rebuild has it off its branch.
  private async registeredWorktree(id: string): Promise<string | undefined> {
    const branch = changeSetBranch(id);
    const configured = this.configuredWorktree(id);
    const worktrees = await this.repository.listWorktrees();
    return (
      worktrees.find((worktree) => worktree.branch === branch) ??
      worktrees.find((worktree) => worktree.path === configured)
    )?.path;
  }

  // Folder of a changeset's worktree: the one git has, while its folder
  // exists, else where a new one goes.
  private async worktreeOf(id: string): Promise<string> {
    const registered = await this.registeredWorktree(id);
    return registered && pathExists(registered)
      ? registered
      : this.configuredWorktree(id);
  }

  private poolKey(id: string): string {
    return `${this.key}#${id}`;
  }

  private configuredWorktree(id: string): string {
    return changeSetWorktreeFolder(
      this.settings.dir,
      this.commonDir,
      this.pathInRepo,
      id,
    );
  }

  // Whether changeset checkouts push their writes, and rebuilds their
  // branches: when the project's do, and the directory's options say so.
  private get pushes(): boolean {
    return Boolean(
      this.settings.checkoutOptions?.autopush && this.settings.autopush,
    );
  }

  // What an open changeset has that no step records: edits in its worktree,
  // and commits on its branch. Read between its writes.
  private async unrecordedOf(
    record: ChangeSetRecord,
  ): Promise<UnrecordedEdits | undefined> {
    if (record.status !== 'active' || this.running.has(record.id)) {
      return undefined;
    }
    const worktree = await this.registeredWorktree(record.id);
    if (!worktree || !pathExists(worktree)) {
      return undefined;
    }
    const path = join(worktree, this.pathInRepo);
    const check = async (): Promise<UnrecordedEdits | undefined> => {
      const status = await new GitManager(path).worktreeStatus();
      if (status.branch !== record.branch) {
        return undefined;
      }
      const history = new GitHistory(path);
      const journal = this.store.journal(record.id);
      const head = await history.resolveRef(record.branch);
      const commits: string[] = [];
      if (!(await history.isAncestor(record.base, head))) {
        commits.push(head);
      } else {
        const outside = new Set(
          await history.commitsOutsideProject(record.base, head),
        );
        for (const commit of await history.commits(record.base, head)) {
          if (outside.has(commit) || !(await journal.step(commit))) {
            commits.push(commit);
          }
        }
      }
      return status.dirty || commits.length > 0
        ? { dirty: status.dirty, commits }
        : undefined;
    };
    const checkout = this.settings.pool.peek(this.poolKey(record.id));
    try {
      return checkout && !checkout.disposed
        ? await checkout.lock.read(check)
        : await check();
    } catch (error) {
      this.logger.warn(
        { error, id: record.id },
        'Could not look for changes made outside Cyberismo',
      );
      return undefined;
    }
  }

  // The changeset `actor` works in, if it is still open.
  private async activeIdOf(actor: ActorRef): Promise<string | undefined> {
    if (actor.kind !== 'user') {
      return undefined;
    }
    const id = (await this.store.active())[actor.id];
    if (id === undefined || !isChangeSetId(id)) {
      return undefined;
    }
    return (await this.store.record(id))?.status === 'active' ? id : undefined;
  }

  private async recordOf(id: string): Promise<ChangeSetRecord> {
    const record = await this.store.record(id);
    if (!record) {
      throw new ChangeSetNotFoundError(id);
    }
    return record;
  }

  private async openRecordOf(id: string): Promise<ChangeSetRecord> {
    const record = await this.recordOf(id);
    if (record.status !== 'active') {
      throw new ChangeSetClosedError(id, record.status);
    }
    return record;
  }

  private async infoOf(
    record: ChangeSetRecord,
    activeId: string | undefined,
    projectHead: string,
  ): Promise<ChangeSetInfo> {
    const doing = this.settings.pool.peek(this.poolKey(record.id))?.changeSet
      ?.gate?.doing;
    const open = record.status === 'active';
    const updating =
      open &&
      (this.store.hasRebuild(record.id) ||
        doing === 'update' ||
        doing === 'revert');
    const progress = this.running.get(record.id);
    const unrecorded = updating ? undefined : await this.unrecordedOf(record);
    return {
      id: record.id,
      title: record.title,
      owner: record.owner,
      created: record.created,
      branch: record.branch,
      base: record.base,
      status: record.status,
      ...(record.updatedAt && { updatedAt: record.updatedAt }),
      ...(record.merged && { merged: record.merged }),
      ...(record.discarded && { discarded: record.discarded }),
      active: record.id === activeId,
      behind: open && record.base !== projectHead,
      updating,
      ...(updating && progress && { progress }),
      ...(unrecorded && { unrecordedEdits: unrecorded }),
      // The review counts come with the change list
      reviewProgress: { reviewed: 0, cards: 0 },
    };
  }

  // An id that no changeset of the repository has: branches are per
  // repository, records per project.
  private async unusedId(): Promise<string> {
    const taken = new Set(
      (await this.repository.listRefs(BRANCHES)).map((ref) => ref.ref),
    );
    for (;;) {
      // Eight characters from [a-z0-9]
      const id = generateRandomString(36, 8);
      if (
        !taken.has(`refs/heads/${changeSetBranch(id)}`) &&
        !(await this.store.record(id))
      ) {
        return id;
      }
    }
  }

  // Commits what the project has that is not committed, as the system.
  // Call holding the project's write lock, so that no write of it runs
  // meanwhile. A project that commits its writes has nothing of its own
  // uncommitted: what is there was edited by hand, and is left to whoever
  // edited it.
  private async commitProjectChanges() {
    if (
      !this.main.autocommits &&
      (await this.main.git.hasUncommittedChanges())
    ) {
      await this.main.git.commit('Commit changes made in the project');
    }
  }

  // Closes a changeset whose start failed after its record was saved.
  private async abandon(record: ChangeSetRecord, actor: ActorRef) {
    try {
      await this.store.saveRecord({
        ...record,
        status: 'discarded',
        discarded: { at: new Date().toISOString(), by: actor },
      });
      await this.repository.deleteRef(`refs/heads/${record.branch}`);
    } catch (error) {
      this.logger.error(
        { error, id: record.id },
        'Could not close a changeset that failed to start',
      );
    }
  }

  // Holds an open changeset's checkout for `doing`: the writes that run on
  // it end first, and later ones are refused as busy.
  private async hold(
    checkout: Checkout | undefined,
    id: string,
    doing: ChangeSetActivity,
  ): Promise<() => void> {
    const binding = checkout?.changeSet;
    if (!checkout || !binding) {
      return () => {};
    }
    const token = Symbol(doing);
    await checkout.lock.exclusive(async () => {
      if (binding.gate) {
        throw new ChangeSetBusyError(id, binding.gate.doing);
      }
      binding.gate = { token, doing };
    });
    return () => {
      if (binding.gate?.token === token) {
        binding.gate = undefined;
      }
    };
  }

  // Opens the checkout of a changeset in its worktree, checking the
  // worktree out again if its folder is gone.
  private async openCheckout(record: ChangeSetRecord): Promise<Checkout> {
    const worktree = await ensureWorktree(
      {
        repository: this.repository,
        pathInRepo: this.pathInRepo,
        worktree: await this.worktreeOf(record.id),
      },
      record,
    );
    await this.reattach(record, worktree);
    await this.pruneSteps(record);
    const options = this.settings.checkoutOptions;
    return Checkout.open(join(worktree, this.pathInRepo), {
      logic: options?.logic,
      autocommit: true,
      autopush: this.pushes,
      watchResourceChanges: false,
      changeSet: changeSetBinding(this.store, record.id),
    });
  }

  // Puts a worktree that a rebuild cut short left on a detached HEAD back
  // on the changeset's branch, which never moved, dropping what the
  // rebuild made, as a stopped rebuild does. A rebuild with its journal is
  // left to its recovery; until then, writes are refused.
  private async reattach(record: ChangeSetRecord, worktree: string) {
    if (
      this.store.hasRebuild(record.id) ||
      (await new GitRepository(worktree).currentBranch()) !== undefined
    ) {
      return;
    }
    this.logger.warn(
      { id: record.id },
      'The worktree of a changeset is off its branch; putting it back',
    );
    await new GitManager(join(worktree, this.pathInRepo)).forceCheckout(
      record.branch,
    );
  }

  // Removes the step files of commits that are not on the changeset's
  // branch any more, unless a rebuild needs them. Only while no checkout
  // of the changeset writes them.
  private async pruneSteps(record: ChangeSetRecord) {
    if (this.store.hasRebuild(record.id)) {
      return;
    }
    const steps = await this.history.commits(
      record.base,
      `refs/heads/${record.branch}`,
    );
    await this.store.journal(record.id).prune(steps);
  }

  private emit(
    action: ChangeSetLifecycleAction,
    id: string,
    actor: ActorRef,
    progress?: UpdateProgress,
  ): void {
    const event: ChangeSetLifecycleEvent = {
      project: this.main.projectPrefix,
      id,
      action,
      actor,
      at: new Date().toISOString(),
      ...(progress && { progress }),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.error({ error }, 'Changeset listener failed');
      }
    }
  }
}
