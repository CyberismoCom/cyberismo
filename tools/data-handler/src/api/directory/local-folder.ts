// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type {
  ActorRef,
  CloneProjectResult,
  CommitIdentity,
  CreateProjectParams,
  CreateProjectResult,
  ProjectErrors,
  ProjectSummary,
} from '@cyberismo/model';
import { cloneProject } from './clone-project.js';
import { Checkout } from '../../state/checkout/checkout.js';
import type { ChangeSetBinding } from '../../state/checkout/change-set-binding.js';
import {
  ChangeSetNotFoundError,
  ChangeSetsDirError,
  ChangeSetsUnavailableError,
  ProjectExistsError,
  ProjectNotFoundError,
  WorkspaceDisposedError,
} from '../../shared/exceptions/index.js';
import { getChildLogger } from '../../shared/utils/log-utils.js';
import {
  changeSetIdOf,
  ChangeSetStore,
  isChangeSetId,
} from '../../infra/changesets/store.js';
import { GitRepository } from '../../infra/git/git-repository.js';
import {
  checkChangeSetsDir,
  defaultChangeSetsDir,
  prepareChangeSetsDir,
} from '../../infra/paths/changeset-dir.js';
import {
  configuredFolders,
  isProjectFolder,
} from '../../infra/paths/project-folders.js';
import { SYSTEM_ACTOR } from '../../infra/tx/tx-record.js';
import { ChangeSets } from '../changesets/change-sets.js';
import {
  changeSetBinding,
  ChangeSetManager,
  type ChangeSetAvailability,
} from '../changesets/manager.js';
import { Workspace, type WorkspaceOptions } from '../workspace.js';
import { ChangeSetPool } from './change-set-pool.js';
import { createAndOpen } from './create-project.js';
import type { OpenOptions, ProjectDirectory } from './project-directory.js';
import { renameProject } from './rename-project.js';

/** Where changeset worktrees go, and how many changesets stay open. */
export interface ChangeSetOptions {
  /**
   * Folder for changeset worktrees; `$XDG_STATE_HOME/cyberismo/changesets`,
   * else `~/.local/state/cyberismo/changesets`, by default, and
   * `%LOCALAPPDATA%\cyberismo\changesets` on Windows. It must be outside
   * the folder of the projects and their repositories. A folder set here is
   * created as the local folder opens, and one that cannot be used fails
   * the open; the default is created with the first worktree, and one that
   * cannot be used only turns changesets off, with a warning.
   */
  dir?: string;
  /** How many changesets the directory keeps open; 3 by default. */
  maxOpen?: number;
  /** Push a changeset's writes when the project pushes its own; off by default. */
  autopush?: boolean;
}

/** How a local folder opens its projects and their changesets. */
export interface LocalFolderOptions extends WorkspaceOptions {
  /** False turns changesets off for every project of the folder. */
  changeSets?: ChangeSetOptions | false;
}

const DEFAULT_MAX_OPEN = 3;

/**
 * The actor's handle over the project at `path`, on a checkout of its own
 * that the caller disposes. When `path` is in the worktree of an open
 * changeset, the checkout is that changeset's: its writes are recorded.
 * @param identity Git author of the actor's commits; unset lets git resolve
 *   it.
 * @throws if `path` is not a project, or its schema version is not supported.
 */
export async function openProjectAt(
  path: string,
  actor: ActorRef,
  identity?: CommitIdentity,
  options?: WorkspaceOptions,
): Promise<Workspace> {
  if (!isProjectFolder(path)) {
    throw new Error(
      `'${path}' is not a project: it has no '.cards' and 'cardRoot'`,
    );
  }
  const changeSet = options?.changeSet ?? (await changeSetAt(path));
  return Workspace.over(
    await Checkout.open(path, { ...options, changeSet }),
    actor,
    identity,
  );
}

/**
 * The id of the open changeset whose worktree has the project at `path`.
 * Such a folder has no changesets of its own: they are managed from the
 * project's folder.
 * @returns undefined if `path` is in no changeset's worktree.
 */
export async function changeSetOfFolder(
  path: string,
): Promise<string | undefined> {
  return (await changeSetAt(path))?.id;
}

// The open changeset whose worktree has the project at `path`. Its writes
// are recorded; and while the worktree is off the changeset's branch, as a
// rebuild leaves it until it ends or is recovered, they are refused.
async function changeSetAt(
  path: string,
): Promise<ChangeSetBinding | undefined> {
  const store = await ChangeSetStore.forProject(path);
  if (!store) {
    return undefined;
  }
  const id = await changeSetIdAt(new GitRepository(path), store);
  if (!id || (await store.record(id))?.status !== 'active') {
    return undefined;
  }
  return changeSetBinding(store, id);
}

// The changeset whose worktree `repository` is in: the one whose branch is
// checked out there. On a detached HEAD, as a rebuild leaves it until it
// ends or is recovered, in a worktree other than the main one: the one the
// worktree's folder is named after, as every changeset worktree is. A
// worktree on any other branch is no changeset's.
async function changeSetIdAt(
  repository: GitRepository,
  store: ChangeSetStore,
): Promise<string | undefined> {
  const branch = await repository.currentBranch();
  if (branch) {
    return changeSetIdOf(branch);
  }
  const top = await repository.showToplevel();
  const [main] = await repository.listWorktrees();
  if (!main || (await realpath(main.path).catch(() => main.path)) === top) {
    return undefined;
  }
  const named = basename(top);
  return isChangeSetId(named) && (await store.record(named))
    ? named
    : undefined;
}

/**
 * The projects in the folder `root`, or `root` itself when it is a project.
 * Every project is opened here; one that fails to load is left out and
 * reported in `failed`.
 * @throws if `root` cannot be scanned.
 * @throws ChangeSetsDirError if the options set a changeset folder that
 *   cannot be used.
 */
export async function localFolder(
  root: string,
  options?: LocalFolderOptions,
): Promise<{ directory: ProjectDirectory; failed: ProjectErrors[] }> {
  const folders = await configuredFolders(root);
  const directory = new LocalFolder(root, options);
  // Checked before any project opens, so that nothing is left to close.
  await directory.prepareSetChangeSetsDir();
  const failed: ProjectErrors[] = [];
  const seen = new Map<string, string>();
  for (const { path, prefix } of folders) {
    const project = await openFolder(path, prefix, options);
    if (isDuplicate(seen, path, project)) {
      continue;
    }
    if (project.checkout) {
      directory.add(project.prefix, project.checkout);
    } else {
      failed.push({
        prefix: project.prefix,
        errors: [
          `Failed to load project (${path}): ${
            project.error instanceof Error
              ? project.error.message
              : String(project.error)
          }`,
        ],
      });
    }
  }
  await directory.cleanUpChangeSets();
  return { directory, failed };
}

type Opened =
  | { prefix: string; checkout: Checkout; error?: undefined }
  | { prefix: string; checkout?: undefined; error: unknown };

// The project at `path` opened, or why it did not open; `prefix` is the
// one its configuration names.
async function openFolder(
  path: string,
  prefix: string,
  options: WorkspaceOptions | undefined,
): Promise<Opened> {
  try {
    const checkout = await Checkout.open(path, options);
    return { prefix: checkout.projectPrefix, checkout };
  } catch (error) {
    return { prefix, error };
  }
}

// Whether an earlier folder had the project's prefix; the later one is
// dropped with a warning.
function isDuplicate(
  seen: Map<string, string>,
  path: string,
  project: Opened,
): boolean {
  const existing = seen.get(project.prefix);
  if (existing === undefined) {
    seen.set(project.prefix, path);
    return false;
  }
  console.warn(
    `Skipping project '${path}': duplicate prefix '${project.prefix}' (already registered from '${existing}')`,
  );
  // Nothing uses the checkout yet, and dispose never rejects.
  void project.checkout?.dispose();
  return true;
}

const logger = getChildLogger({ module: 'localFolder' });

// The directory reads settings as the system; it owns the checkout, not the handle.
function systemSettings(checkout: Checkout) {
  return Workspace.over(checkout, SYSTEM_ACTOR).settings;
}

// prefix -> Checkout of the projects under one folder.
class LocalFolder implements ProjectDirectory {
  private readonly checkouts = new Map<string, Checkout>();
  // Projects that a replace is reopening; a lookup waits for the reopen.
  private readonly reopening = new Map<string, Promise<void>>();
  // Projects whose reopen failed: their folder, and why.
  private readonly failed = new Map<string, { path: string; error: unknown }>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pool: ChangeSetPool;
  // The folder for changeset worktrees, checked once without creating it;
  // or why changesets are off for the whole folder. A folder set in the
  // options is created and checked as the folder opens.
  private changeSetsDir?: Promise<{ dir: string } | { reason: string }>;
  // The folder for changeset worktrees, created when the first worktree is
  // checked out, or as the folder opens when it was set; or why it cannot
  // be.
  private madeDir?: Promise<{ dir: string } | { reason: string }>;
  // The changesets of each project, by its main checkout, or why it has
  // none. A project that has none is asked again once it is reopened or
  // read again, as it may have come to be in a git repository; one whose
  // changesets failed to be set up is asked again each time.
  private readonly managers = new WeakMap<
    Checkout,
    Promise<ChangeSetAvailability>
  >();
  // The main checkouts of the projects found to have no changesets.
  private readonly withoutChangeSets = new WeakSet<Checkout>();
  // How many times each project was read again, so that a "no" found while
  // it was read again is not kept.
  private readonly reloads = new WeakMap<Checkout, number>();

  constructor(
    private readonly root: string,
    private readonly options: LocalFolderOptions | undefined,
  ) {
    const changeSets = options?.changeSets || {};
    this.pool = new ChangeSetPool({
      maxOpen: changeSets.maxOpen ?? DEFAULT_MAX_OPEN,
    });
  }

  add(prefix: string, checkout: Checkout) {
    if (this.checkouts.has(prefix)) {
      throw new Error(`Project '${prefix}' is already registered`);
    }
    this.hold(prefix, checkout);
  }

  private hold(prefix: string, checkout: Checkout) {
    this.checkouts.set(prefix, checkout);
    // A write's event names the project's prefix once the write is done, so
    // a rename is followed only if it stands.
    checkout.changeFeed.subscribe(({ project, changes }) => {
      this.follow(checkout, project);
      if (changes.some((change) => change.kind === 'project.reloaded')) {
        this.reloads.set(checkout, (this.reloads.get(checkout) ?? 0) + 1);
        this.forgetNoChangeSets(checkout);
      }
    });
  }

  // Has a project that was found to have no changesets asked again.
  private forgetNoChangeSets(checkout: Checkout) {
    if (this.withoutChangeSets.delete(checkout)) {
      this.managers.delete(checkout);
    }
  }

  // Runs `fn` after the renames, creates and clones started before it, so
  // each one's check sees the prefixes the earlier ones took.
  private serially<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  // Whether a project has `prefix`: under its key, or on disk inside a write
  // that renamed it and has not ended yet.
  private holds(prefix: string): boolean {
    return (
      this.checkouts.has(prefix) ||
      this.failed.has(prefix) ||
      [...this.checkouts.values()].some(
        (checkout) => checkout.projectPrefix === prefix,
      )
    );
  }

  // Keeps `checkout` under `prefix`, its prefix now, unless another project
  // holds it.
  private follow(checkout: Checkout, prefix: string) {
    if (this.checkouts.has(prefix)) {
      return;
    }
    for (const [key, held] of this.checkouts) {
      if (held === checkout) {
        this.checkouts.delete(key);
        this.checkouts.set(prefix, checkout);
        return;
      }
    }
  }

  private checkout(prefix: string): Checkout {
    const checkout = this.checkouts.get(prefix);
    if (!checkout) {
      throw new ProjectNotFoundError(prefix);
    }
    return checkout;
  }

  // The checkout of the project `prefix` once a reopen of it has ended.
  private async lookup(prefix: string): Promise<Checkout> {
    await this.reopening.get(prefix);
    const failure = this.failed.get(prefix);
    if (failure) {
      const reason =
        failure.error instanceof Error
          ? failure.error.message
          : String(failure.error);
      throw new WorkspaceDisposedError(
        `Project '${prefix}' failed to reopen: ${reason}`,
      );
    }
    return this.checkout(prefix);
  }

  async list(): Promise<ProjectSummary[]> {
    return Array.from(this.checkouts.entries()).map(([prefix, checkout]) => {
      const { name, category, description } = systemSettings(checkout);
      return {
        prefix,
        name,
        category: category || undefined,
        description: description || undefined,
      };
    });
  }

  async open(
    prefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
    options?: OpenOptions,
  ): Promise<Workspace> {
    const main = await this.lookup(prefix);
    const target = options?.target ?? 'main';
    if (target === 'main') {
      return Workspace.over(main, actor, identity);
    }
    if (target === 'active') {
      const found = await this.changeSetsOf(prefix);
      const manager = 'manager' in found ? found.manager : undefined;
      const record = await manager?.activeOf(actor);
      return Workspace.over(
        manager && record ? await manager.checkout(record.id) : main,
        actor,
        identity,
      );
    }
    if (!isChangeSetId(target)) {
      throw new ChangeSetNotFoundError(target);
    }
    const found = await this.changeSetsOf(prefix);
    if ('reason' in found) {
      throw new ChangeSetsUnavailableError(prefix, found.reason);
    }
    return Workspace.over(
      await found.manager.checkout(target),
      actor,
      identity,
    );
  }

  async changeSets(
    prefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
  ): Promise<ChangeSets | undefined> {
    let found: ChangeSetAvailability;
    try {
      found = await this.changeSetsOf(prefix);
    } catch (error) {
      // A project that failed to load has none
      if (error instanceof WorkspaceDisposedError) {
        return undefined;
      }
      throw error;
    }
    return 'manager' in found
      ? new ChangeSets(found.manager, actor, identity)
      : undefined;
  }

  /**
   * Creates the changeset folder set in the options, and checks that it can
   * be used. The built-in default is left to be checked when changesets are
   * first used, and created with the first worktree.
   * @throws ChangeSetsDirError if the folder set cannot be used.
   */
  async prepareSetChangeSetsDir(): Promise<void> {
    const dir = (this.options?.changeSets || {}).dir;
    if (dir === undefined) {
      return;
    }
    const prepared = await prepareChangeSetsDir(dir, this.root);
    if ('reason' in prepared) {
      throw new ChangeSetsDirError(dir, prepared.reason);
    }
    this.changeSetsDir = this.madeDir = Promise.resolve(prepared);
  }

  /**
   * Finishes closing the changesets that the folder's projects left half
   * closed. Only projects that have had a changeset are looked at. Failures
   * are logged.
   */
  async cleanUpChangeSets(): Promise<void> {
    if (this.options?.changeSets === false) {
      return;
    }
    for (const [prefix, checkout] of this.checkouts) {
      try {
        if ((await ChangeSetStore.forProject(checkout.basePath))?.exists()) {
          await this.changeSetsOf(prefix);
        }
      } catch (error) {
        logger.error({ error, prefix }, 'Cleaning up changesets failed');
      }
    }
  }

  /**
   * Closes the checkouts of the open changesets of the project with
   * `prefix`, once their reads and writes have ended. The next use opens
   * them again.
   * @throws ProjectNotFoundError if the directory has no such project.
   */
  async closeChangeSets(prefix: string): Promise<void> {
    const found = await this.managers.get(await this.lookup(prefix));
    if (found && 'manager' in found) {
      await this.pool.evictProject(found.manager.key);
    }
  }

  // The changesets of the project `prefix`, or why it has none. The first
  // time, half-closed changesets are cleaned up. The default folder for
  // worktrees is checked, but created only when the first worktree is
  // checked out.
  private async changeSetsOf(prefix: string): Promise<ChangeSetAvailability> {
    const main = await this.lookup(prefix);
    const changeSets = this.options?.changeSets;
    if (changeSets === false) {
      return { reason: 'Changesets are turned off' };
    }
    this.changeSetsDir ??= checkChangeSetsDir(
      this.configuredDir(),
      this.root,
    ).then((checked) => this.turnedOffIf(checked));
    const dir = await this.changeSetsDir;
    if ('reason' in dir) {
      return dir;
    }
    let found = this.managers.get(main);
    if (!found) {
      found = this.createChangeSets(main, prefix, dir.dir);
      this.managers.set(main, found);
    }
    return found;
  }

  // The folder for changeset worktrees, as configured.
  private configuredDir(): string {
    return (this.options?.changeSets || {}).dir ?? defaultChangeSetsDir();
  }

  // Logs that changesets are off for the whole folder, when the default
  // folder for their worktrees cannot be used.
  private turnedOffIf(
    dir: { dir: string } | { reason: string },
  ): { dir: string } | { reason: string } {
    if ('reason' in dir) {
      logger.warn(
        { reason: dir.reason, dir: this.configuredDir() },
        'Changesets are turned off for the folder',
      );
    }
    return dir;
  }

  // Creates the default folder for changeset worktrees once, and checks it
  // again; returns why it cannot be used, if it cannot. A folder that
  // cannot be used turns changesets off for the whole folder from then on.
  // A folder set in the options was made as the folder opened.
  private async makeChangeSetsDir(): Promise<string | undefined> {
    this.madeDir ??= prepareChangeSetsDir(this.configuredDir(), this.root).then(
      (prepared) => {
        if ('reason' in prepared) {
          this.changeSetsDir = Promise.resolve(this.turnedOffIf(prepared));
        }
        return prepared;
      },
    );
    const made = await this.madeDir;
    return 'reason' in made ? made.reason : undefined;
  }

  private async createChangeSets(
    main: Checkout,
    prefix: string,
    dir: string,
  ): Promise<ChangeSetAvailability> {
    const reloads = this.reloads.get(main) ?? 0;
    let found: ChangeSetAvailability;
    try {
      // A changeset's worktree opened as a project would start changesets
      // from the changeset, and merge them into it.
      found = (await changeSetAt(main.basePath))
        ? { reason: 'The folder is the worktree of a changeset' }
        : await ChangeSetManager.create(main, {
            pool: this.pool,
            dir,
            makeDir: () => this.makeChangeSetsDir(),
            checkoutOptions: this.options,
            autopush: (this.options?.changeSets || {}).autopush ?? false,
          });
    } catch (error) {
      logger.error({ error, prefix }, 'Setting up changesets failed');
      this.managers.delete(main);
      return { reason: 'Changesets could not be set up for the project' };
    }
    if ('reason' in found) {
      if ((this.reloads.get(main) ?? 0) === reloads) {
        this.withoutChangeSets.add(main);
      } else {
        // Read again while it was asked: it is asked again next time
        this.managers.delete(main);
      }
      logger.debug({ prefix, reason: found.reason }, 'No changesets');
      return found;
    }
    try {
      await found.manager.cleanUp();
    } catch (error) {
      logger.error({ error, prefix }, 'Cleaning up changesets failed');
    }
    return found;
  }

  async create(
    params: CreateProjectParams,
    actor: ActorRef,
    identity?: CommitIdentity,
  ): Promise<CreateProjectResult> {
    const path = join(this.root, params.prefix);
    return this.serially(async () => {
      // A renamed project keeps its folder, which a create would write into.
      if (this.holds(params.prefix) || Checkout.isCreated(path)) {
        throw new ProjectExistsError(params.prefix);
      }
      const { checkout, result } = await createAndOpen(
        path,
        params,
        actor,
        identity,
        this.options,
      );
      this.add(params.prefix, checkout);
      return result;
    });
  }

  async clone(url: string): Promise<CloneProjectResult> {
    const folders = await cloneProject(url, this.root);

    return this.serially(async () => {
      const registered: { prefix: string; name: string }[] = [];
      const skippedDuplicates: string[] = [];
      const seen = new Map<string, string>();

      for (const { path, prefix } of folders) {
        const project = await openFolder(path, prefix, this.options);
        if (isDuplicate(seen, path, project)) {
          continue;
        }
        if (this.holds(project.prefix)) {
          await project.checkout?.dispose();
          skippedDuplicates.push(project.prefix);
          continue;
        }
        if (!project.checkout) {
          throw project.error;
        }
        this.add(project.prefix, project.checkout);
        registered.push({
          prefix: project.prefix,
          name: project.checkout.configuration.name,
        });
      }

      return {
        projects: registered,
        ...(skippedDuplicates.length > 0 && { skippedDuplicates }),
      };
    });
  }

  async rename(
    prefix: string,
    newPrefix: string,
    actor: ActorRef,
    identity?: CommitIdentity,
    { force = false }: { force?: boolean } = {},
  ): Promise<void> {
    await this.serially(async () => {
      const ws = await this.open(prefix, actor, identity);
      if (newPrefix !== prefix && this.holds(newPrefix)) {
        throw new ProjectExistsError(newPrefix);
      }
      await renameProject(ws, newPrefix, { force });
    });
  }

  async dispose(): Promise<void> {
    await this.serially(async () => {
      await this.pool.dispose();
      for (const checkout of this.checkouts.values()) {
        await this.close(checkout);
      }
    });
  }

  // Closes a project's checkout, after the changesets opened from it.
  private async close(checkout: Checkout): Promise<void> {
    const changeSets = await this.managers.get(checkout);
    if (changeSets && 'manager' in changeSets) {
      await changeSets.manager.dispose();
    }
    await checkout.dispose();
  }

  // Reopens a project that failed to reopen, too.
  async replace(prefix: string): Promise<void> {
    await this.serially(async () => {
      const old = this.checkouts.get(prefix);
      const path = old?.basePath ?? this.failed.get(prefix)?.path;
      if (path === undefined) {
        throw new ProjectNotFoundError(prefix);
      }
      let reopened!: () => void;
      this.reopening.set(
        prefix,
        new Promise((resolve) => (reopened = resolve)),
      );
      try {
        // The old checkout lets go of the files before the new one reads them.
        if (old) {
          await this.close(old);
        }
        this.checkouts.delete(prefix);
        try {
          this.hold(prefix, await Checkout.open(path, this.options));
          this.failed.delete(prefix);
        } catch (error) {
          this.failed.set(prefix, { path, error });
          logger.error({ error, prefix }, 'Reopening the project failed');
          throw error;
        }
      } finally {
        this.reopening.delete(prefix);
        reopened();
      }
    });
  }
}
