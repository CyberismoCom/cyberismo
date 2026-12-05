// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { join } from 'node:path';

import { SCHEMA_VERSION } from '@cyberismo/migrations';
import type {
  ActorRef,
  CardDiff,
  ChangeList,
  ChangeSetActivity,
  ChangeSetInfo,
  ChangeSetLifecycleAction,
  ChangeSetLifecycleEvent,
  CommitIdentity,
  MergeCheck,
  MergeResult,
  QuestionId,
  RecoveredEdits,
  RevertPlan,
  StopChoice,
  UnrecordedEdits,
  UpdateProgress,
  UpdateResult,
} from '@cyberismo/model';
import type { ChangeSetPool } from '../directory/change-set-pool.js';
import { schemaVersionOf } from '../directory/migrate-project.js';
import type { WorkspaceOptions } from '../workspace.js';
import {
  changeSummary,
  type ChangeSummary,
} from '../../domain/changesets/index.js';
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
import { SYSTEM_ACTOR, type TxRecord } from '../../infra/tx/tx-record.js';
import {
  ChangeSetBehindError,
  ChangeSetBusyError,
  ChangeSetClosedError,
  ChangeSetMergeUndoError,
  ChangeSetNotFoundError,
  ChangeSetsUnavailableError,
  DHValidationError,
  RevertPlanStaleError,
  WorkspaceDisposedError,
} from '../../shared/exceptions/index.js';
import { isInside, pathExists } from '../../shared/utils/file-utils.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import { generateRandomString } from '../../shared/utils/random.js';
import type { ChangeSetBinding } from '../../state/checkout/change-set-binding.js';
import { Checkout } from '../../state/checkout/checkout.js';
import {
  asMergeCheck,
  checkMerge,
  isBehind,
  projectRefusals,
  scanBetweenWrites,
  type ContentCache,
} from './merge-check.js';
import {
  announceReload,
  checkedSteps,
  rebuild,
  scanSteps,
  unrecordedIn,
  type CheckedSteps,
  type RebuildOptions,
  type StepScan,
} from './rebuild.js';
import { putBackOnBranch, recoveredRef } from './put-back.js';
import {
  ensureWorktree,
  recoverRebuild,
  type RecoveryContext,
} from './recovery.js';
import { finishClosing, retire, type RetireContext } from './retire.js';
import {
  ChangeSetReview,
  type ChangedAttachment,
  type LiveState,
} from './review.js';

const BRANCHES = `refs/heads/${changeSetBranch('')}`;

// The 'updating' events of one update are this far apart at least, in
// milliseconds.
const PROGRESS_MS = 250;

/** What the changesets of a directory's projects share. */
export interface ChangeSetSettings {
  /** The directory's open changeset checkouts. */
  pool: ChangeSetPool;
  /**
   * Folder for changeset worktrees, checked and real; it is created only
   * when the first worktree is checked out in it.
   */
  dir: string;
  /**
   * Creates the folder for changeset worktrees, if it is not there yet,
   * and checks it again. Called before a worktree is checked out.
   * @returns why the folder cannot be used, in words that hold no paths;
   *   undefined when it can.
   */
  makeDir(): Promise<string | undefined>;
  /** Options of the directory's checkouts. */
  checkoutOptions?: WorkspaceOptions;
  /** Whether changeset checkouts push their writes, when the project's do. */
  autopush: boolean;
}

/**
 * Where a project is, for whether its changesets are behind it: its last
 * commit, and whether it has changes that are not committed.
 */
interface ProjectPosition {
  head: string;
  dirty: () => Promise<boolean>;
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

// Whether the project in `path` is on an older schema than this version.
async function onOlderSchema(path: string): Promise<boolean> {
  const version = await schemaVersionOf(path).catch(() => undefined);
  return version !== undefined && version < SCHEMA_VERSION;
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
  // How many times this process started to change each changeset's
  // worktree outside its writes: a rebuild, or a drop of what no step
  // records
  private readonly worked = new Map<string, number>();
  // When each running rebuild last told how far it is
  private readonly told = new Map<string, number>();
  private readonly logger = getChildLogger({ module: 'ChangeSetManager' });
  private readonly review: ChangeSetReview;
  // What merge checks found of each changeset's content, by the heads
  private readonly contents: ContentCache = new Map();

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
    this.review = new ChangeSetReview({
      history,
      store,
      prefix: () => main.projectPrefix,
    });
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
    // One for all of them: the project's git status is read once at most
    const position = await this.projectPosition();
    const infos: ChangeSetInfo[] = [];
    for (const record of records) {
      infos.push(await this.infoOf(record, active, position));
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
      await this.projectPosition(),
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
      ? this.infoOf(record, record.id, await this.projectPosition())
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
    await this.makeDir();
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
    return this.infoOf(
      record,
      activate ? record.id : undefined,
      await this.projectPosition(),
    );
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
    this.contents.delete(id);
    this.emit('discarded', id, actor);
  }

  /**
   * Merges a changeset into the project, as `actor`: the project's branch
   * is moved forward to the changeset's head, so the project's history gets
   * the changeset's commits, with their original authors and times, and no
   * merge commit. Writes that run on the changeset end first, and are
   * merged. When the project does not commit its writes, its changes that
   * are not committed are committed first, as the system; the changeset
   * must then be updated before it is merged. The changeset is closed
   * after; its work stays under `refs/cyberismo/changesets/merged/<id>`.
   * Cards not reviewed do not stop a merge.
   * @param actor Who merges; any editor may.
   * @param identity Git author of the actor's commits.
   * @param id The changeset.
   * @returns the commit the project is at, the cards it changed, and the
   *   policy checks that fail with the changeset and did not without it.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has edits or commits
   *   that no step records.
   * @throws ChangeSetBehindError if the project changed after the
   *   changeset's base, also in another project of its repository, or the
   *   changeset is on an older schema: update the changeset first.
   * @throws ChangeSetProjectEditedError if the project commits its writes
   *   and has changes made by hand that are not committed.
   * @throws ChangeSetInvalidError if the changeset adds validation errors.
   * @throws ChangeSetLogicError if the logic programs fail with the
   *   changeset and do not without it.
   * @throws ChangeSetMergeUndoError if the merge failed after the project
   *   moved, and the project could not be moved back.
   */
  public async merge(
    actor: ActorRef,
    identity: CommitIdentity | undefined,
    id: string,
  ): Promise<MergeResult> {
    const result = await this.store.serially(async () => {
      await this.reconcile(id);
      const record = await this.openRecordOf(id);
      if (this.store.hasRebuild(id)) {
        throw new ChangeSetBusyError(id, 'update');
      }
      if (await this.leftOnOlderSchema(record)) {
        // Its checkout cannot be opened, so no write runs on it: refused as
        // a merge check finds it, as behind unless something comes first
        const { refusals } = await checkMerge({
          record,
          scan: () => this.scanForCheck(record),
          checkout: async () => undefined,
          main: this.main,
          projectHead: () => this.committedProjectHead(),
          all: false,
        });
        throw refusals[0];
      }
      const checkout = await this.acquire(id);
      // The writes that run on the changeset end first, and are merged;
      // later ones are refused until the merge ends
      const release = await this.hold(checkout, id, 'merge');
      try {
        return await this.mergeHeld(actor, identity, record, checkout);
      } finally {
        release();
      }
    });
    this.contents.delete(id);
    this.emit('merged', id, actor);
    return result;
  }

  // Merges a changeset whose checkout the merge holds.
  private async mergeHeld(
    actor: ActorRef,
    identity: CommitIdentity | undefined,
    record: ChangeSetRecord,
    checkout: Checkout,
  ): Promise<MergeResult> {
    const { id } = record;
    // What mergeCheck tells, found the same way; the first cause refuses
    const { head, refusals, warnings } = await checkMerge({
      record,
      scan: () =>
        scanBetweenWrites(
          checkout.basePath,
          this.store.journal(id),
          record,
          checkout.lock,
        ),
      checkout: async () => checkout,
      main: this.main,
      projectHead: () => this.committedProjectHead(),
      all: false,
    });
    if (refusals.length > 0) {
      throw refusals[0];
    }
    // Nothing opens the changeset while the project takes it in and it is
    // closed
    return this.settings.pool.whileClosing(
      this.poolKey(id),
      () => new ChangeSetBusyError(id, 'merge'),
      async () => {
        const changes = await this.mergeIntoProject(
          actor,
          identity,
          record,
          head,
        );
        await this.retireMerged({
          ...record,
          status: 'merged',
          merged: { at: new Date().toISOString(), by: actor, commit: head },
        });
        return {
          commit: head,
          cards: { updated: changes.updated, removed: changes.removed },
          warnings,
        };
      },
    );
  }

  // Moves the project's branch forward to `head`, in one write of the
  // project as `actor`, which re-reads the project and tells what changed.
  // The write is refused before it starts when the project cannot take the
  // changeset. Should the write fail after the branch moved, for example
  // when the logic programs refuse the merged project, the branch is moved
  // back before the write's other undo runs. A fast-forward that git
  // refuses moved nothing; it ends the write without its undo, which would
  // also drop edits made by hand, and is thrown after it.
  private async mergeIntoProject(
    actor: ActorRef,
    identity: CommitIdentity | undefined,
    record: ChangeSetRecord,
    head: string,
  ): Promise<ChangeSummary> {
    let tx: TxRecord | undefined;
    let refusal: unknown;
    let changes: ChangeSummary | undefined;
    try {
      await this.main.lock.write(
        { actor, identity, check: () => this.checkProjectTakes(record) },
        async () => {
          const running = this.main.lock.currentTx()!;
          tx = running;
          const summary = changeSummary(
            await this.history.changedFiles(record.base, head),
            this.main.projectPrefix,
          );
          running.restoreTo = record.base;
          try {
            await this.main.git.fastForward(head);
          } catch (error) {
            running.restoreTo = undefined;
            // The project's write lock keeps out its other writers, but not
            // those of another project of the same repository
            const projectHead = await this.history.headCommit();
            refusal =
              projectHead === record.base
                ? error
                : new ChangeSetBehindError(record.id, record.base, projectHead);
            return;
          }
          // Only a write that merged has the merge's name; any other one
          // commits what it finds as any write does
          running.message = `Merge changeset "${record.title}"`;
          await this.main.reload(summary);
          running.commit = head;
          running.cause = 'merge';
          running.changeSet = record.id;
          changes = summary;
        },
      );
    } catch (error) {
      if (tx?.restoreFailed) {
        this.logger.error(
          { error, id: record.id, old: record.base, head },
          'A merge failed, and the project could not be moved back',
        );
        throw new ChangeSetMergeUndoError(record.id, record.base, head, {
          cause: error,
        });
      }
      throw error;
    }
    if (refusal !== undefined) {
      throw refusal;
    }
    return changes!;
  }

  // Refuses a merge that the project cannot take: the project moved on
  // from the changeset's base, or, when it commits its writes, it has
  // changes made by hand, which the merge's write would commit in its name.
  // Takes no lock, so that the merge's write can call it at its admission.
  private async checkProjectTakes(record: ChangeSetRecord) {
    const [refusal] = await projectRefusals(
      this.main,
      record,
      await this.history.headCommit(),
      await this.main.git.worktreeStatus(),
      false,
    );
    if (refusal) {
      throw refusal;
    }
  }

  /**
   * What a merge of an open changeset would meet now, found the way the
   * merge finds it, without merging and without holding the changeset:
   * every cause that would refuse it, in the order the merge meets them,
   * and the policy checks it would warn of. The changeset's content is
   * checked only when nothing holds it and it has nothing unrecorded; what
   * that finds is kept while neither the changeset nor the project moves.
   * Nothing is committed: when the project does not commit its writes, its
   * changes that are not committed count as the project moving on, since
   * the merge would commit them first. A rebuild cut short counts as an
   * update holding the changeset, and is left to the next update or merge
   * to finish or undo. The checkout is opened only for the content checks,
   * or to put its worktree back on its branch.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   */
  public async mergeCheck(id: string): Promise<MergeCheck> {
    const record = await this.openRecordOf(id);
    const check = async (busy?: ChangeSetBusyError) =>
      asMergeCheck(
        await checkMerge({
          record,
          ...(busy && { busy }),
          scan: () => this.scanForCheck(record),
          checkout: () => this.checkoutForCheck(record),
          main: this.main,
          projectHead: () => this.history.headCommit(),
          all: true,
          cache: this.contents,
        }),
      );
    const doing = this.doingOf(id);
    if (doing) {
      return check(new ChangeSetBusyError(id, doing));
    }
    try {
      return await check();
    } catch (error) {
      // A merge or a discard that closes it refuses to open it meanwhile
      if (!(error instanceof ChangeSetBusyError)) {
        throw error;
      }
      return check(error);
    }
  }

  // What holds an open changeset in this process: what holds its checkout,
  // or an update that runs or was cut short.
  private doingOf(id: string): ChangeSetActivity | undefined {
    return (
      this.openOf(id)?.changeSet?.gate?.doing ??
      (this.running.has(id) || this.store.hasRebuild(id) ? 'update' : undefined)
    );
  }

  // Reads an open changeset's steps, and what no step records, for a merge
  // check. Its checkout is not opened for it while its worktree is on its
  // branch: one left on an older schema cannot be. A worktree that is gone
  // or off its branch is left to the checkout, which puts it back. As with
  // the content checks, an update or a hold that starts after the merge
  // check saw none makes it busy: the worktree is then off its branch, or
  // half made, between the writes, which would tell of changes made outside
  // Cyberismo that are not there. The scan holds the checkout's lock, so
  // what holds the changeset when it starts holds it throughout; without a
  // checkout, a rebuild or a drop that started meanwhile is seen after it.
  private async scanForCheck(record: ChangeSetRecord): Promise<StepScan> {
    const { id } = record;
    const journal = this.store.journal(id);
    const worked = this.worked.get(id);
    const idle = () => {
      const doing = this.doingOf(id);
      if (doing || this.worked.get(id) !== worked) {
        throw new ChangeSetBusyError(id, doing ?? 'update');
      }
    };
    if (!this.openOf(id)) {
      const worktree = await this.registeredWorktree(id);
      if (worktree && pathExists(worktree)) {
        const scan = await scanBetweenWrites(
          join(worktree, this.pathInRepo),
          journal,
          record,
          undefined,
          idle,
        );
        idle();
        if (scan.branch === record.branch) {
          return scan;
        }
      }
    }
    const checkout = await this.acquire(id);
    return scanBetweenWrites(
      checkout.basePath,
      journal,
      record,
      checkout.lock,
      idle,
    );
  }

  // Counts a change of a changeset's worktree outside its writes, as it
  // starts.
  private work(id: string) {
    this.worked.set(id, (this.worked.get(id) ?? 0) + 1);
  }

  // The checkout of an open changeset for the content checks of a merge
  // check; none when its worktree is on an older schema, which a checkout
  // cannot open. The project's migration has then moved on from the
  // changeset's base, and the changeset needs an update first.
  private async checkoutForCheck(
    record: ChangeSetRecord,
  ): Promise<Checkout | undefined> {
    return (await this.leftOnOlderSchema(record))
      ? undefined
      : this.acquire(record.id);
  }

  // Whether the worktree of a changeset whose checkout is not open is on an
  // older schema than this version, so that a checkout cannot open it.
  private async leftOnOlderSchema(record: ChangeSetRecord): Promise<boolean> {
    if (this.openOf(record.id)) {
      return false;
    }
    const worktree = await this.registeredWorktree(record.id);
    return (
      worktree !== undefined &&
      (await onOlderSchema(join(worktree, this.pathInRepo)))
    );
  }

  // Closes a merged changeset. Its record says so first; should the rest
  // fail, the project has the changeset all the same, and a clean-up
  // finishes closing it.
  private async retireMerged(record: ChangeSetRecord) {
    await this.store.saveRecord(record);
    try {
      await finishClosing(this.retireContext, record);
    } catch (error) {
      this.logger.error(
        { error, id: record.id },
        'Could not finish closing a merged changeset',
      );
    }
  }

  /**
   * What a changeset changes compared with its base, open or closed: its
   * changed configuration, then its changed cards, each with the ops made
   * on it, its review state, and whether the project transitioned it since
   * the base; and the counts of each kind and state. Read from git, so a
   * changeset under an update shows what it had before.
   * @throws ChangeSetNotFoundError if the project has no such changeset.
   */
  public async changes(id: string): Promise<ChangeList> {
    const record = await this.recordOf(id);
    const position = await this.projectPosition();
    return this.review.changeList(
      record,
      await this.liveStateOf(record, position),
      position.head,
    );
  }

  /**
   * One changed card of a changeset at its base and at its head: its
   * change, metadata, content line by line, attachments and history.
   * @throws ChangeSetNotFoundError if the project has no such changeset.
   * @throws CardUnchangedError if the changeset does not change the card.
   */
  public async cardDiff(id: string, cardKey: string): Promise<CardDiff> {
    const record = await this.recordOf(id);
    return this.review.cardDiff(
      record,
      cardKey,
      await this.history.headCommit(),
    );
  }

  /**
   * An attachment of a changed card, by the object id its card diff
   * gives, at the base or at the head: its bytes, name and media type.
   * @throws ChangeSetNotFoundError if the project has no such changeset.
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws AttachmentNotFoundError if the card diff has no attachment with
   *   that object id.
   */
  public async attachment(
    id: string,
    cardKey: string,
    oid: string,
  ): Promise<ChangedAttachment> {
    return this.review.attachment(await this.recordOf(id), cardKey, oid);
  }

  /**
   * Marks a changed card of an open changeset reviewed as it is now, or
   * takes its mark back. The mark lapses when the card's change changes.
   * @param fingerprint The fingerprint of the card's change as the reviewer
   *   saw it; when it is given, a card changed since is not marked.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws ReviewStaleError if the card changed after the reviewer saw it.
   */
  public async markReviewed(
    actor: ActorRef,
    id: string,
    cardKey: string,
    isReviewed: boolean,
    fingerprint?: string,
  ): Promise<void> {
    const marked = await this.store.serially(async () =>
      this.review.mark(
        await this.openRecordOf(id),
        cardKey,
        isReviewed,
        actor,
        fingerprint,
      ),
    );
    if (marked) {
      this.emit('reviewed', id, actor);
    }
  }

  /**
   * Plans the revert of one card of an open changeset: the ops it leaves
   * out, the later ops that go with them, and the other cards it undoes.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws CardUnchangedError if the changeset does not change the card.
   * @throws CardRevertError if the card changed only through another card.
   */
  public async revertPlan(id: string, cardKey: string): Promise<RevertPlan> {
    const record = await this.openRecordOf(id);
    return this.review.plan(record, await this.review.list(record), cardKey)
      .plan;
  }

  /**
   * Reverts one card of a changeset: rebuilds the changeset onto its own
   * base without the ops of the plan. The project is not read, so no
   * question about it is asked; an op that cannot be made without the
   * reverted ones stops the revert with a question, as an update does.
   * The card's review mark is taken away.
   * @param actor Who reverts; any editor may.
   * @param id The changeset.
   * @param cardKey The card.
   * @param planId The id of the plan the revert was asked for after.
   * @param decisions Answers to the questions of an earlier round.
   * @throws ChangeSetNotFoundError, ChangeSetClosedError
   * @throws ChangeSetBusyError if something else holds the changeset.
   * @throws ChangeSetUnrecordedError if the changeset has edits or commits
   *   that no step records.
   * @throws RevertPlanStaleError if the changeset changed after the plan.
   * @throws CardUnchangedError, CardRevertError as revertPlan does.
   */
  public async revert(
    actor: ActorRef,
    id: string,
    cardKey: string,
    planId: string,
    decisions: Record<QuestionId, StopChoice> = {},
  ): Promise<UpdateResult> {
    return this.rebuildAs(
      actor,
      id,
      'reverted',
      async (record, rebuildWith) => {
        const result = await rebuildWith(async () => ({
          onto: record.base,
          mode: 'revert',
          // Planned again once the writes on the changeset have ended, so
          // that the ops left out are those of the plan asked for
          drop: async (checked) => {
            const { plan, drop } = this.review.plan(
              record,
              await this.review.list(record, checked),
              cardKey,
            );
            if (plan.planId !== planId) {
              throw new RevertPlanStaleError(id, cardKey);
            }
            return drop;
          },
          decisions,
        }));
        if (result.status === 'updated') {
          await this.review.clearMark(record, cardKey, actor);
        }
        return result;
      },
    );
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
    return this.rebuildAs(actor, id, 'updated', async (record, rebuildWith) => {
      // Before the project is read, and also when it has not moved
      await this.refuseUnrecorded(record);
      const onto = await this.committedProjectHead();
      // One left on an older schema is behind all the same, and is migrated
      if (onto === record.base && !(await this.leftOnOlderSchema(record))) {
        await this.store.saveDecisions(id, {});
        return { status: 'up-to-date' };
      }
      return rebuildWith(async () => {
        const prepared = await this.prepareOldSchema(record, onto);
        return {
          onto,
          mode: 'update',
          decisions,
          ...(prepared && { prepared }),
        };
      });
    });
  }

  // Rebuilds an open changeset in the store's turn, once a rebuild of it
  // that was cut short is finished or undone. `run` is given the changeset
  // and makes the rebuild with `rebuildWith`, which marks the changeset as
  // rebuilding while it gets the options and runs, and tells how far it
  // is. The rebuild is told as `done` when it ends, and as 'stopped' when it
  // stops with questions, or fails after it was told to run.
  private async rebuildAs(
    actor: ActorRef,
    id: string,
    done: Extract<ChangeSetLifecycleAction, 'updated' | 'reverted'>,
    run: (
      record: ChangeSetRecord,
      rebuildWith: (
        optionsOf: () => Promise<
          Omit<
            RebuildOptions,
            'base' | 'actor' | 'store' | 'main' | 'onProgress'
          >
        >,
      ) => Promise<UpdateResult>,
    ) => Promise<UpdateResult>,
  ): Promise<UpdateResult> {
    let reported = false;
    const running = this.store.serially(async () => {
      await this.reconcile(id);
      const record = await this.openRecordOf(id);
      return run(record, async (optionsOf) => {
        this.running.set(id, undefined);
        this.work(id);
        try {
          const options = await optionsOf();
          const checkout = await this.acquire(id);
          return await rebuild(checkout, {
            ...options,
            base: record.base,
            actor,
            store: this.store,
            main: this.main,
            onProgress: (progress) => {
              reported = true;
              this.tell(id, actor, progress);
            },
          });
        } finally {
          this.running.delete(id);
          this.told.delete(id);
        }
      });
    });
    let result: UpdateResult;
    try {
      result = await running;
    } catch (error) {
      // Those told that it runs are told that it ended
      if (reported) {
        this.emit('stopped', id, actor);
      }
      throw error;
    }
    if (result.status === 'updated') {
      this.emit(done, id, actor);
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
      this.work(id);
      const path = join(
        await ensureWorktree(await this.recoveryContext(id), record),
        this.pathInRepo,
      );
      // Nothing opens the changeset meanwhile, and the writes on it end
      // before its branch is reset: none that succeeded is dropped.
      return this.settings.pool.whileClosing(
        this.poolKey(id),
        () => new ChangeSetBusyError(id, 'update'),
        async (open) => {
          const checkout = open && !open.disposed ? open : undefined;
          const release = await this.hold(checkout, id, 'update');
          try {
            if (checkout) {
              await checkout.lock.exclusive(async () => {
                await this.dropUnrecordedIn(record, path);
                await checkout.reload();
              });
            } else {
              await this.dropUnrecordedIn(record, path);
            }
          } finally {
            release();
          }
          return checkout;
        },
      );
    });
    if (checkout) {
      await announceReload(checkout, { actor });
    }
  }

  /**
   * Drops what a recovery saved of the worktree of a changeset, open or
   * closed, by removing the recovered ref and its reflog. Dropping what is
   * not there does nothing.
   * @throws ChangeSetNotFoundError
   */
  public async dropRecoveredEdits(id: string): Promise<void> {
    await this.store.serially(async () => {
      await this.recordOf(id);
      await this.repository.deleteRef(recoveredRef(id));
    });
  }

  // Puts the worktree back on the branch without its edits, and the branch
  // back on its last commit that a step records.
  private async dropUnrecordedIn(record: ChangeSetRecord, path: string) {
    const git = new GitManager(path);
    const journal = this.store.journal(record.id);
    await git.forceCheckout(record.branch);
    const { head, lastRecorded } = await scanSteps(
      path,
      journal,
      record.id,
      record.base,
    );
    if (lastRecorded !== head) {
      this.logger.warn(
        { id: record.id, from: head, to: lastRecorded },
        'Dropping commits of a changeset that no step records',
      );
      await git.resetKeep(lastRecorded);
    }
    await journal.prune(
      await new GitHistory(path).commits(record.base, lastRecorded),
    );
  }

  // Refuses an open changeset that has changes not made through Cyberismo,
  // read between its writes. Its checkout is not opened for it: one left on
  // an older schema cannot be. A worktree off its branch is left to the
  // checkout, which puts it back when it opens.
  private async refuseUnrecorded(record: ChangeSetRecord) {
    const open = this.openOf(record.id);
    const path =
      open?.basePath ??
      join(
        await ensureWorktree(await this.recoveryContext(record.id), record),
        this.pathInRepo,
      );
    const scan = await scanBetweenWrites(
      path,
      this.store.journal(record.id),
      record,
      open?.lock,
    );
    if (scan.branch === record.branch) {
      const unrecorded = unrecordedIn(record.id, scan);
      if (unrecorded) {
        throw unrecorded;
      }
    }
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
    if (!(await onOlderSchema(path))) {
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
      makeDir: () => this.makeDir(),
      ...(checkout && { checkout }),
    };
  }

  // Tells how far an update is: always when it has the changeset and knows
  // its steps, and then a few times a second at most, the first and the
  // last steps always.
  private tell(id: string, actor: ActorRef, progress: UpdateProgress) {
    this.running.set(id, progress);
    if (progress.op) {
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
    }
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
      const scan = await scanSteps(
        path,
        this.store.journal(record.id),
        record.id,
        record.base,
      );
      if (scan.branch !== record.branch) {
        return undefined;
      }
      return scan.dirty || scan.unrecorded.length > 0
        ? { dirty: scan.dirty, files: scan.files, commits: scan.unrecorded }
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

  // The checkout of a changeset, when it is open.
  private openOf(id: string): Checkout | undefined {
    const checkout = this.settings.pool.peek(this.poolKey(id));
    return checkout && !checkout.disposed ? checkout : undefined;
  }

  private async openRecordOf(id: string): Promise<ChangeSetRecord> {
    const record = await this.recordOf(id);
    if (record.status !== 'active') {
      throw new ChangeSetClosedError(id, record.status);
    }
    return record;
  }

  // Where the project is now, for whether its changesets are behind it.
  // Whether it has changes that are not committed is read when first
  // asked, and once: a project that commits its writes, or that moved on
  // from every base it is compared with, pays no git status for it.
  private async projectPosition(): Promise<ProjectPosition> {
    const head = await this.history.headCommit();
    let dirty: Promise<boolean> | undefined;
    return {
      head,
      dirty: () => (dirty ??= this.main.git.hasUncommittedChanges()),
    };
  }

  // What a changeset is doing now, and what git does not tell of it.
  private async liveStateOf(
    record: ChangeSetRecord,
    position: ProjectPosition,
  ): Promise<LiveState> {
    const doing = this.settings.pool.peek(this.poolKey(record.id))?.changeSet
      ?.gate?.doing;
    const open = record.status === 'active';
    const updating =
      open &&
      (this.store.hasRebuild(record.id) ||
        doing === 'update' ||
        doing === 'revert');
    const unrecorded = updating ? undefined : await this.unrecordedOf(record);
    return {
      behind:
        open &&
        ((await isBehind(this.main, record, position.head, position.dirty)) ||
          (await this.leftOnOlderSchema(record))),
      updating,
      ...(unrecorded && { unrecordedEdits: unrecorded }),
    };
  }

  // How far the review of a changeset is. A changeset whose branch or
  // archive ref is gone from git, which a clean-up tidies up, counts as
  // having no cards, so that it is still listed. Any other failure to read
  // its changes is not hidden.
  private async reviewProgressOf(
    record: ChangeSetRecord,
  ): Promise<ChangeSetInfo['reviewProgress']> {
    try {
      return await this.review.progress(record);
    } catch (error) {
      const ref = this.review.refOf(record);
      if (
        ref === undefined ||
        (await this.repository.listRefs(ref)).some((each) => each.ref === ref)
      ) {
        throw error;
      }
      this.logger.warn(
        { error, id: record.id, ref },
        'The ref of a changeset is gone; it counts as having no changes',
      );
      return { reviewed: 0, cards: 0 };
    }
  }

  private async infoOf(
    record: ChangeSetRecord,
    activeId: string | undefined,
    position: ProjectPosition,
  ): Promise<ChangeSetInfo> {
    const live = await this.liveStateOf(record, position);
    const progress = this.running.get(record.id);
    const recovered = await this.recoveredEditsOf(record.id);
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
      ...live,
      ...(live.updating && progress && { progress }),
      ...(recovered && { recoveredEdits: recovered }),
      reviewProgress: await this.reviewProgressOf(record),
    };
  }

  // What a recovery saved of the worktree of a changeset, while it is kept.
  private async recoveredEditsOf(
    id: string,
  ): Promise<RecoveredEdits | undefined> {
    const ref = recoveredRef(id);
    const found = (await this.repository.listRefs(ref)).find(
      (each) => each.ref === ref,
    );
    if (!found) {
      return undefined;
    }
    const commit = found.oid;
    const [saved] = await this.history.log(`${commit}^`, commit);
    return {
      ref,
      commit,
      at: saved?.date ?? (await this.history.parentAndDate(commit)).date,
      files: (saved?.files ?? []).toSorted(),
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

  // The project's last commit, once its changes that are not committed are
  // committed, when it does not commit its writes. Under the project's
  // write lock, as a start reads its base.
  private committedProjectHead(): Promise<string> {
    return this.main.lock.exclusive(async () => {
      if (this.main.disposed) {
        throw new WorkspaceDisposedError();
      }
      await this.commitProjectChanges();
      return this.history.headCommit();
    });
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
        makeDir: () => this.makeDir(),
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

  // Makes the folder for worktrees ready before one is checked out in it.
  private async makeDir() {
    const reason = await this.settings.makeDir();
    if (reason !== undefined) {
      throw new ChangeSetsUnavailableError(this.main.projectPrefix, reason);
    }
  }

  // Puts a worktree that a rebuild cut short left on a detached HEAD back
  // on the changeset's branch, which never moved, dropping what the
  // rebuild made, as a stopped rebuild does. What the worktree had that its
  // HEAD did not is saved under the recovered ref first. A rebuild with its
  // journal is left to its recovery; until then, writes are refused.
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
    const path = join(worktree, this.pathInRepo);
    await putBackOnBranch(new GitManager(path), path, record);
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
