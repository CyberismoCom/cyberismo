// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import type {
  ActorRef,
  ChangeSetActivity,
  ChangeSetInfo,
  ChangeSetLifecycleAction,
  ChangeSetLifecycleEvent,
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
import { finishClosing, retire, type RetireContext } from './retire.js';

const BRANCHES = `refs/heads/${changeSetBranch('')}`;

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
    return records.map((record) => this.infoOf(record, active, head));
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
    return (
      record && this.infoOf(record, record.id, await this.history.headCommit())
    );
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

  private infoOf(
    record: ChangeSetRecord,
    activeId: string | undefined,
    projectHead: string,
  ): ChangeSetInfo {
    const doing = this.settings.pool.peek(this.poolKey(record.id))?.changeSet
      ?.gate?.doing;
    const open = record.status === 'active';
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
      updating:
        open &&
        (this.store.hasRebuild(record.id) ||
          doing === 'update' ||
          doing === 'revert'),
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
    const worktree = await this.worktreeOf(record.id);
    if (!pathExists(worktree)) {
      await this.repository.pruneWorktrees();
      await this.repository.addWorktree(
        worktree,
        record.branch,
        undefined,
        this.pathInRepo,
      );
    }
    await this.reattach(record, worktree);
    await this.pruneSteps(record);
    const options = this.settings.checkoutOptions;
    return Checkout.open(join(worktree, this.pathInRepo), {
      logic: options?.logic,
      autocommit: true,
      autopush: Boolean(options?.autopush && this.settings.autopush),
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
  ): void {
    const event: ChangeSetLifecycleEvent = {
      project: this.main.projectPrefix,
      id,
      action,
      actor,
      at: new Date().toISOString(),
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
