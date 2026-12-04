// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// node
import { join, resolve } from 'node:path';
import { readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { CalculationEngine } from '../engine/calculation-engine.js';
import { CardKeyRegistry } from '../cards/card-keys.js';
import { CardTree, type CardTreeChange } from '../cards/card-tree.js';
import {
  CardNotFoundError,
  ChangeSetBusyError,
  ChangeSetUnrecordedError,
  DuplicateCardKeyError,
  WorkspaceDisposedError,
} from '../../shared/exceptions/index.js';
import { type CardNode, type ModuleContent } from '@cyberismo/model';
import { pathExists } from '../../shared/utils/file-utils.js';
import { isModulePath } from '../../shared/utils/card-utils.js';
import { ProjectConfiguration } from './project-settings.js';
import { resourceName } from '../../shared/utils/resource-utils.js';
import { ProjectPaths } from '../../infra/paths/project-paths.js';
import { readCardsConfig } from '../../infra/paths/cards-config.js';
import { ResourceHandler } from '../resources/resource-handler.js';
import { ContentWatcher } from './project-content-watcher.js';
import { getChildLogger, initLogger } from '../../shared/utils/log-utils.js';
import { refusedNested, RWLock } from '../../infra/tx/rw-lock.js';
import { GitSync } from '../../infra/git/git-sync.js';
import { GitManager } from '../../infra/git/git-manager.js';
import { GitHistory } from '../../infra/git/git-history.js';
import {
  commitTrailers,
  type TxRecord,
  type WriteFrame,
} from '../../infra/tx/tx-record.js';
import {
  ChangeFeed,
  changedAnything,
  recordSettingsChange,
} from '../../infra/tx/change-feed.js';
import { Validate } from '../../domain/validation/validate.js';
import type { LogicBackendFactory } from '../../infra/logic/logic-backend.js';
import { clingoLogicBackend } from '../../infra/logic/clingo-backend.js';
import type { ChangeSetBinding } from './change-set-binding.js';
import { changeSetBranch } from '../../infra/changesets/store.js';
import { SCHEMA_VERSION } from '@cyberismo/migrations';

import type { TemplateResource } from '../../domain/resources/template-resource.js';
import type { Level } from 'pino';

/**
 * Options for Project initialization. All default to off.
 *
 * watchResourceChanges - Project refreshes automatically on filesystem
 *   changes in `.cards`. Unrelated to git.
 * autocommit - Make writes git transactions: commit after a successful write,
 *   roll back to the last commit after a failed one.
 * autopush - Also push each autocommit to the remote, in the background.
 *   Requires autocommit; see the note in the constructor.
 * logic - Makes the logic backend of each opened checkout; clingo when unset.
 * changeSet - Binds the checkout to a changeset: it then always autocommits,
 *   and records each public write as a step. Internal.
 */
export interface CheckoutOptions {
  watchResourceChanges?: boolean;
  autocommit?: boolean;
  autopush?: boolean;
  logic?: LogicBackendFactory;
  /** @internal */
  changeSet?: ChangeSetBinding;
}

/** How a checkout is opened: its options and the level it logs at. */
export interface OpenOptions extends CheckoutOptions {
  logLevel?: Level;
}

/**
 * Represents project folder.
 */
export class Checkout {
  public static cardContentFile = 'index.adoc';
  public static cardMetadataFile = 'index.json';
  public static projectConfigFileName = 'cardsConfig.json';
  public static schemaContentFile = '.schema';

  public basePath: string;
  public readonly lock = new RWLock('Checkout', (mode, frame) =>
    this.admit(mode, frame),
  );
  public readonly changeFeed: ChangeFeed;
  /** Set once the holder has let go of this checkout; nothing may apply into it. */
  public disposed = false;
  private disposing?: Promise<void>;
  public calculationEngine: CalculationEngine;
  private projectCardTree: CardTree;
  // Kept here because a TemplateResource does not survive resources.changed().
  private templateCardTrees: Map<string, CardTree> = new Map();
  public readonly keyRegistry: CardKeyRegistry;
  private gitManager: GitManager;
  private readonly gitHistory: GitHistory;
  private readonly gitSync: GitSync;
  private logger = getChildLogger({ module: 'Project' });
  private projectPaths: ProjectPaths;
  private resourceHandler: ResourceHandler;
  private resourceWatcher: ContentWatcher | undefined;
  private settings: ProjectConfiguration;
  private cachedAllModulePrefixes: string[] = [];

  constructor(
    path: string,
    private options: CheckoutOptions = {
      watchResourceChanges: false,
    },
  ) {
    const settings = new ProjectConfiguration(
      join(path, '.cards', 'local', Checkout.projectConfigFileName),
    );
    this.basePath = path;
    this.settings = settings;
    this.changeFeed = new ChangeFeed(
      options.changeSet ? { changeSet: options.changeSet.id } : 'main',
    );
    this.keyRegistry = new CardKeyRegistry(() => settings.cardKeyPrefix);
    this.projectCardTree = new CardTree({
      name: 'project',
      rootPath: join(path, 'cardRoot'),
      kind: 'project',
      writable: true,
      keys: this.keyRegistry,
      onChange: (change) => this.recordCardChange(change),
    });

    // A changeset's history is its record: every write is a commit.
    if (this.options.changeSet) {
      this.options.autocommit = true;
    }

    // Pushing only makes sense for commits this process makes, and both
    // autopush call sites sit inside the autocommit branch below, so autopush
    // on its own would be inert. Normalised here rather than at each entry
    // point, so the CLI and the server cannot disagree about it.
    this.options.autopush = this.options.autocommit && this.options.autopush;

    this.logger.info({ path }, 'Initializing project');

    const logic = (this.options.logic ?? clingoLogicBackend)({
      id: randomUUID(),
      label: settings.cardKeyPrefix,
    });
    this.calculationEngine = new CalculationEngine(this, logic);
    this.projectPaths = new ProjectPaths(path);
    this.resourceHandler = new ResourceHandler(this);

    this.logger.info(
      { name: this.settings.name },
      'Project initialization complete',
    );

    this.refreshAllModulePrefixes();

    const ignoreRenameFileChanges = true;

    // Watch changes in .cards if there are multiple instances of Project being
    // run concurrently.
    if (this.options.watchResourceChanges) {
      this.resourceWatcher = new ContentWatcher(
        ignoreRenameFileChanges,
        this.paths.resourcesFolder,
        (fileName: string) => {
          void (async () => {
            this.resources.handleFileSystemChange(
              join(this.paths.resourcesFolder, fileName),
            );
            this.resources.changed();
          })();
        },
      );
    }

    this.gitManager = new GitManager(path);
    this.gitHistory = new GitHistory(path);

    // Registered first: a write that moved the checked-out branch, such as a
    // merge, has it moved back before anything restores or re-reads files.
    this.lock.onWriteError(async (_error, tx) => {
      if (tx.restoreTo) await this.restoreHead(tx);
    });

    // Registered next, so the logic transaction has ended before the hooks
    // below rebuild the programs from the files.
    this.lock.onWriteError(() => this.calculationEngine.abortWrite());

    // Every write ends by committing all programs, rebuilt from the caches,
    // to the logic backend, which may refuse them.
    this.lock.onAfterWrite(async () => {
      await this.calculationEngine.commitWrite();
    });

    const changeSet = this.options.changeSet;
    this.gitSync = new GitSync(
      this.gitManager,
      changeSet ? { branch: changeSetBranch(changeSet.id) } : {},
    );

    if (this.options.autocommit) {
      // A changeset saves the step of a write before its commit, so a step
      // whose commit lands is never lost.
      if (changeSet) {
        this.lock.onAfterWrite((tx) => this.prepareStep(changeSet, tx));
      }

      // Commit after successful writes. A write that brought in commits
      // made elsewhere, such as a merge, has nothing left to commit and
      // keeps the commit it set. A changeset being rebuilt is pushed by the
      // write that ends the rebuild.
      this.lock.onAfterWrite(async (tx) => {
        tx.commit =
          (await this.gitManager.commit(
            tx.message ?? 'Autocommit',
            tx.identity,
            commitTrailers(tx.actor),
            { authorDate: { at: tx.at, timeZone: tx.timeZone } },
          )) ?? tx.commit;
        if (!changeSet?.rebuilding) {
          this.pushInBackground();
        }
      });

      // The step is filed under the commit. A write that made no commit
      // changed nothing, and leaves no step.
      if (changeSet) {
        this.lock.onAfterWrite(async (tx) => {
          if (tx.commit && tx.ops.length > 0) {
            await changeSet.journal.commit(tx.commit);
          } else {
            await changeSet.journal.abort();
          }
        });
      }

      // Rollback on failed writes. A write that changed nothing before a
      // write nested in it was refused has nothing to undo: the rollback
      // would only erase changes made by hand.
      this.lock.onWriteError(async (error, tx) => {
        if (refusedNested(error) && !changedAnything(tx)) {
          return;
        }
        await this.gitManager.rollback();
        await this.repopulate();
      });

      // A failed write leaves no step. If its commit landed all the same,
      // the pending step is kept for the next write, or the next open, to
      // adopt.
      if (changeSet) {
        this.lock.onWriteError(async (_error, tx) => {
          if (!tx.commit) {
            await changeSet.journal.abort();
          }
        });
      }
    } else {
      // Without a rollback, a failed write that changed something may leave
      // the caches and the files apart; clients are told to reload.
      this.lock.onWriteError(async (_error, tx) => {
        if (!changedAnything(tx)) {
          return;
        }
        try {
          await this.repopulate();
        } catch (repopulateError) {
          // The write's own error is the one its caller needs.
          this.logger.error({ error: repopulateError }, 'Repopulate failed');
          return;
        }
        tx.cause = 'failed-write';
        this.changeFeed.seal(tx, this.projectPrefix);
      });
    }

    // Registered last: a write is numbered only once every hook before it,
    // the commit included, has succeeded. The writes a rebuild makes again
    // get no event of their own; the rebuild seals one when it ends.
    this.lock.onAfterWrite(async (tx) => {
      if (changeSet?.rebuilding) {
        return;
      }
      this.changeFeed.seal(tx, this.projectPrefix);
    });
    this.lock.onReleased((tx) => this.changeFeed.publish(tx));
  }

  /**
   * Opens the checkout at `path` and loads it. Its holder disposes it.
   * @throws if the project's schema version is not supported.
   */
  public static async open(
    path: string,
    options?: OpenOptions,
  ): Promise<Checkout> {
    // Set up logger before constructing anything so eager child loggers work
    if (options?.logLevel) {
      const logPath = join(path, '.logs', 'cyberismo_data-handler.log');
      initLogger(options.logLevel, logPath);
    }
    const checkout = new Checkout(path, {
      watchResourceChanges: options?.watchResourceChanges,
      autocommit: options?.autocommit,
      autopush: options?.autopush,
      logic: options?.logic,
      changeSet: options?.changeSet,
    });
    const compat = checkout.configuration.checkSchemaVersion();
    if (!compat.isCompatible) {
      await checkout.dispose();
      throw new Error(compat.message);
    }
    try {
      await checkout.initialize();
    } catch (error) {
      await checkout.dispose();
      throw error;
    }
    return checkout;
  }

  /**
   * Loads the checkout: module resources, caches, git and the engine's facts.
   */
  public async initialize() {
    this.resources.changedModules();
    await this.populateCaches();
    await this.initializeGit();
    if (this.options.changeSet) {
      await this.options.changeSet.journal.adoptPending(this.gitHistory);
    }
    await this.calculationEngine.generate();
  }

  /** The changeset this checkout is bound to, if any. @internal */
  public get changeSet(): ChangeSetBinding | undefined {
    return this.options.changeSet;
  }

  // Nothing runs on a disposed checkout, also what was queued before the
  // dispose: once the running ones end, its holder may reopen the files.
  // A changeset's checkout refuses a write while something holds the
  // changeset, unless the write has its token. Without the token, it also
  // refuses a write while the worktree is off the changeset's branch, as a
  // rebuild leaves it until it ends or is recovered: the write's commit
  // would move no branch. And it refuses a write over files changed outside
  // the API, also one with the token: the write's commit would take them
  // in, and its rollback would erase them.
  private async admit(mode: 'read' | 'write', frame?: WriteFrame) {
    if (this.disposed) throw new WorkspaceDisposedError();
    const changeSet = this.options.changeSet;
    if (mode !== 'write' || !changeSet) {
      return;
    }
    if (changeSet.gate && frame?.pass !== changeSet.gate.token) {
      throw new ChangeSetBusyError(changeSet.id, changeSet.gate.doing);
    }
    const held = changeSet.gate !== undefined;
    const status = await this.gitManager.worktreeStatus();
    if (!held && status.branch !== changeSetBranch(changeSet.id)) {
      throw new ChangeSetBusyError(changeSet.id, 'update');
    }
    // A step that an earlier write left pending, because its file failed
    // after its commit, is filed before this write saves its own.
    await changeSet.journal.adoptPending(this.gitHistory);
    if (status.dirty) {
      throw new ChangeSetUnrecordedError(changeSet.id, {
        dirty: true,
        files: status.files,
        commits: [],
      });
    }
  }

  // Saves the step of a write that recorded ops, before its commit. A
  // write that recorded no op must change nothing: its commit would be
  // one that no step records. It is failed instead, and rolled back. Only
  // a write method that records no op, a mistake in the code, gets here.
  private async prepareStep(changeSet: ChangeSetBinding, tx: TxRecord) {
    if (tx.ops.length === 0) {
      if (await this.gitManager.hasUncommittedChanges()) {
        throw new Error(
          'A write to a changeset changed files without recording what it did',
        );
      }
      return;
    }
    await changeSet.journal.prepare({
      v: 1,
      id: tx.stepId ?? randomUUID(),
      parent: await this.gitHistory.headCommit(),
      actor: tx.actor,
      identity: tx.identity,
      at: tx.at.toISOString(),
      timeZone: tx.timeZone,
      message: tx.message ?? 'Autocommit',
      // Open refuses a project on any other schema version.
      schemaVersion: SCHEMA_VERSION,
      ops: tx.ops,
    });
  }

  // Records a tree mutation into the write running it, and into the op
  // being recorded; outside a write (loading, direct tree use) there is
  // nothing to record into.
  private recordCardChange({ updated = [], removed = [] }: CardTreeChange) {
    const tx = this.lock.currentTx();
    if (!tx) {
      return;
    }
    for (const cards of [tx.touched.cards, tx.opCards]) {
      if (!cards) {
        continue;
      }
      for (const key of updated) {
        cards.removed.delete(key);
        cards.updated.add(key);
      }
      for (const key of removed) {
        cards.updated.delete(key);
        cards.removed.add(key);
      }
    }
  }

  // Moves the checked-out branch back to where the failed write found it.
  // Git refuses while a file that the move changes has a local change; with
  // autocommit, that change is the failed write's own, so it is dropped and
  // the move tried again. A failure is logged and marked on the write, not
  // thrown, so that the hooks after this one run.
  private async restoreHead(tx: TxRecord) {
    const ref = tx.restoreTo!;
    try {
      try {
        await this.gitManager.resetKeep(ref);
      } catch (error) {
        if (!this.options.autocommit) throw error;
        await this.gitManager.rollback();
        await this.gitManager.resetKeep(ref);
      }
    } catch (error) {
      tx.restoreFailed = true;
      this.logger.error(
        { error, ref },
        'Could not move the branch back after a failed write',
      );
    }
  }

  /**
   * Re-reads the checkout in place after git moved its files, so handles
   * over it stay valid. Inside a write, records `changed` into the running
   * write; outside one, only re-reads. The caller keeps other reads and
   * writes out while it runs.
   * @internal
   * @param changed What git changed: card keys, resource names, and
   *   whether the settings changed.
   */
  public async reload(changed?: {
    updated?: string[];
    removed?: string[];
    resources?: string[];
    settings?: boolean;
  }): Promise<void> {
    await this.repopulate();
    if (!changed) {
      return;
    }
    this.recordCardChange(changed);
    if (changed.settings) {
      recordSettingsChange(this.lock);
    }
    const resources = this.lock.currentTx()?.touched.resources;
    for (const name of changed.resources ?? []) {
      resources?.add(name);
    }
  }

  // Re-reads settings, modules, resources, cards and facts from disk, in
  // place, so handles over the checkout stay valid.
  private async repopulate() {
    // In place: the key registry reads the prefix from this object.
    this.settings.reload();
    this.refreshAllModulePrefixes();
    this.resources.changed();
    this.resources.changedModules();
    this.clearCards();
    // Keys handed out to a write that failed are never claimed.
    this.keyRegistry.forgetAllocated();
    await this.populateCardsCache();
    Validate.getInstance().clearCaches();
    await this.calculationEngine.generate();
  }

  /** The tree holding the project's own cards. */
  public get cardTree(): CardTree {
    return this.projectCardTree;
  }

  /**
   * Reserves card keys for cards that are about to be created.
   * @param count How many keys to allocate.
   * @param hints The template card keys the new keys are for, one per key.
   * @returns the keys, in the order of the hints.
   */
  public allocateCardKeys(count: number, hints?: string[]): string[] {
    return this.keyRegistry.allocate(count, hints);
  }

  /**
   * The tree holding one template's cards, created on first use.
   * @param cardsFolder The template's 'c' folder. Only needed the first time,
   *   and when the folder has moved.
   */
  public templateTree(templateName: string, cardsFolder?: string): CardTree {
    const known = this.templateCardTrees.get(templateName);
    if (known) {
      if (cardsFolder && resolve(cardsFolder) !== resolve(known.rootPath)) {
        known.rebase(templateName, cardsFolder);
      }
      return known;
    }
    const rootPath = cardsFolder ?? this.templateCardsFolder(templateName);
    if (!rootPath) {
      throw new Error(`Template '${templateName}' does not exist`);
    }
    const tree = new CardTree({
      name: templateName,
      rootPath,
      kind: 'template',
      writable: !isModulePath(rootPath),
      keys: this.keyRegistry,
      onChange: (change) => this.recordCardChange(change),
    });
    this.templateCardTrees.set(templateName, tree);
    return tree;
  }

  /**
   * Every template tree the project knows about.
   */
  public templateTrees(): CardTree[] {
    return [...this.templateCardTrees.values()];
  }

  /**
   * The tree that holds a card.
   * @param cardKey Card key to look up.
   * @throws CardNotFoundError if no tree holds the card
   */
  public treeOf(cardKey: string): CardTree {
    const tree = this.keyRegistry.ownerOf(cardKey);
    if (!tree) {
      throw new CardNotFoundError(cardKey);
    }
    return tree;
  }

  /**
   * Moves a template's tree to a new name and folder, after the template has
   * been renamed on disk.
   */
  public renameTemplateTree(
    oldName: string,
    newName: string,
    cardsFolder: string,
  ) {
    const tree = this.templateCardTrees.get(oldName);
    if (!tree) {
      this.templateTree(newName, cardsFolder);
      return;
    }
    // A tree may already have been created under the new name by a read that
    // ran between the folder rename and this call; it is empty, and the cards
    // are in the tree being renamed.
    this.templateCardTrees.get(newName)?.clear();
    this.templateCardTrees.delete(oldName);
    tree.rebase(newName, cardsFolder);
    this.templateCardTrees.set(newName, tree);
  }

  /**
   * Drops a template's tree, e.g. when the template is deleted.
   * @param templateName Full name of the template.
   */
  public removeTemplateTree(templateName: string) {
    this.templateCardTrees.get(templateName)?.clear();
    this.templateCardTrees.delete(templateName);
  }

  /**
   * The tree of one container.
   * @param container 'project', or a full template name.
   */
  public containerTree(container: string): CardTree {
    return container === 'project'
      ? this.cardTree
      : this.templateTree(container);
  }

  // The 'c' folder of a template, resolved through its resource.
  private templateCardsFolder(templateName: string): string {
    const template = this.templateResource(templateName);
    return template ? template.templateCardsFolder() : '';
  }

  // Finds specific module.
  private async findModule(
    moduleName: string,
  ): Promise<{ name: string; path: string } | undefined> {
    const moduleExists = this.resources.moduleNames().includes(moduleName);
    if (!moduleExists) {
      return undefined;
    }

    // For modules, we need to construct the local path where the module is stored
    const moduleConfig = this.configuration.modules?.find(
      (module) => module.name === moduleName,
    );
    if (!moduleConfig) {
      return undefined;
    }

    return {
      name: moduleName,
      path: join(this.paths.modulesFolder, moduleConfig.name),
    };
  }

  // Refreshes the cached list of all module prefixes.
  // This includes both direct and transient module dependencies.
  private refreshAllModulePrefixes(): void {
    const prefixes: string[] = [this.projectPrefix];

    try {
      const modules = readdirSync(this.paths.modulesFolder, {
        withFileTypes: true,
      })
        .filter((item) => item.isDirectory())
        .map((item) => item.name);

      prefixes.push(...modules);
    } catch {
      // If modules folder doesn't exist, fall back to configuration modules only
      const moduleNames = this.configuration.modules.map((item) => item.name);
      prefixes.push(...moduleNames);
    }

    this.cachedAllModulePrefixes = prefixes;
  }

  /**
   * Populate template cards into the card cache.
   */
  private async populateTemplateCards(templateNames?: string[]): Promise<void> {
    try {
      const all = this.resources.templates();

      // A tree whose template is no longer listed is stale whatever the scope.
      const present = new Set(all.map((template) => template.fullName));
      for (const name of this.templateCardTrees.keys()) {
        if (!present.has(name)) {
          this.removeTemplateTree(name);
        }
      }

      const templates = all.filter(
        (template) =>
          !templateNames || templateNames.includes(template.fullName),
      );

      await Promise.all(
        templates.map((template) =>
          this.templateTree(
            template.fullName,
            template.templateCardsFolder(),
          ).load(),
        ),
      );
    } catch (error) {
      // A duplicate card key is a defect in the project, not a broken
      // template that can be skipped: with two cards claiming one key the
      // cache cannot represent both, so the caller has to hear about it.
      if (error instanceof DuplicateCardKeyError) {
        throw error;
      }
      this.logger.error(
        { error },
        'Failed to populate template cards into the card cache',
      );
    }
  }

  /**
   * Populate both the project cards, and all template cards into card cache.
   */
  private async populateCardsCache(): Promise<void> {
    await this.cardTree.load();
    await this.populateTemplateCards();
  }

  /**
   * Returns path to a card's attachment folder.
   * @param cardKey card key
   * @returns path to a card's attachment folder.
   */
  public cardAttachmentFolder(cardKey: string): string {
    return this.treeOf(cardKey).attachmentFolderOf(cardKey);
  }

  /**
   * Returns path to a card's folder.
   * @param cardKey card key
   * @returns path to a card's folder.
   */
  public async cardFolder(cardKey: string): Promise<string> {
    return this.keyRegistry.has(cardKey)
      ? this.treeOf(cardKey).pathOf(cardKey)
      : '';
  }

  /**
   * Returns project configuration.
   * @returns project configuration.
   */
  public get configuration(): ProjectConfiguration {
    return this.settings;
  }

  /**
   * Looks up a template resource by its name.
   * @param templateName Full resource name in the form `<prefix>/templates/<name>`
   *   (e.g. 'decision/templates/decision').
   * @returns the template resource, or undefined if not found.
   */
  public templateResource(templateName: string): TemplateResource | undefined {
    try {
      return this.resources.byType(templateName, 'templates');
    } catch {
      return undefined;
    }
  }

  /**
   * Lets go of the checkout: no read or write runs on it from now on. Stops
   * watching the files, waits for the running reads and writes to end, then
   * closes the logic backend. Never rejects; a failure to close is logged.
   */
  public dispose(): Promise<void> {
    this.disposed = true;
    this.resourceWatcher?.close();
    this.resourceWatcher = undefined;
    this.disposing ??= this.lock
      .exclusive(() => this.calculationEngine.close())
      .catch((error: unknown) => {
        this.logger.error({ error }, 'Closing the checkout failed');
      });
    return this.disposing;
  }

  /**
   * Finds root of a project
   * @param path Path where to start looking for the project root.
   * @returns path to a project root, or empty string.
   */
  public static async findProjectRoot(path: string): Promise<string> {
    const currentPath = resolve(join(path, '.cards'));
    if (pathExists(currentPath)) {
      return path;
    }

    const parentPath = resolve(path, '..');
    if (parentPath === path) {
      return '';
    }

    return Checkout.findProjectRoot(parentPath);
  }

  /**
   * When card changes.
   * @param changedCard Card that was changed.
   */
  public async handleCardChanged(changedCard: CardNode) {
    // Notify the calculation engine about the change
    return this.calculationEngine.handleCardChanged(changedCard);
  }

  /**
   * When card is moved.
   * @param movedCard Card that moved
   * @param newParentCard New parent for the 'movedCard'
   * @param oldParentCard Previous parent of the 'movedCard'
   */
  public async handleCardMoved(movedCard: CardNode) {
    await this.handleCardChanged(movedCard);
    await this.calculationEngine.handleCardMoved();
  }

  /**
   * Checks if a given path is a project.
   * @param path Path to a project
   * @returns true, if in the given path there is a project; false otherwise
   */
  static isCreated(path: string): boolean {
    return pathExists(join(path, 'cardRoot'));
  }

  /**
   * Returns details of a certain module.
   * @param moduleName Name of the module.
   * @returns module details, or undefined if module cannot be found.
   */
  public async module(moduleName: string): Promise<ModuleContent | undefined> {
    const module = await this.findModule(moduleName);
    if (module && module.path) {
      const modulePath = module.path;
      const moduleConfig = await readCardsConfig(
        join(modulePath, Checkout.projectConfigFileName),
      );
      return {
        name: moduleConfig.name,
        description: moduleConfig.description || '',
        version: moduleConfig.version,
        modules: moduleConfig.modules,
        hubs: moduleConfig.hubs,
        path: modulePath,
        cardKeyPrefix: moduleConfig.cardKeyPrefix,
        calculations: this.resources.moduleResourceNames(
          'calculations',
          moduleName,
        ),
        cardTypes: this.resources.moduleResourceNames('cardTypes', moduleName),
        fieldTypes: this.resources.moduleResourceNames(
          'fieldTypes',
          moduleName,
        ),
        graphModels: this.resources.moduleResourceNames(
          'graphModels',
          moduleName,
        ),
        graphViews: this.resources.moduleResourceNames(
          'graphViews',
          moduleName,
        ),
        linkTypes: this.resources.moduleResourceNames('linkTypes', moduleName),
        reports: this.resources.moduleResourceNames('reports', moduleName),
        templates: this.resources.moduleResourceNames('templates', moduleName),
        workflows: this.resources.moduleResourceNames('workflows', moduleName),
      };
    }
    return undefined;
  }

  /**
   * Returns a class that handles the project's paths.
   */
  public get paths(): ProjectPaths {
    return this.projectPaths;
  }

  /**
   * Returns the project's GitManager instance.
   */
  public get git(): GitManager {
    return this.gitManager;
  }

  /** Whether each write is committed when it ends. @internal */
  public get autocommits(): boolean {
    return Boolean(this.options.autocommit);
  }

  /**
   * Initialize git repo for autocommit mode. No-op if autocommit is disabled.
   */
  public async initializeGit(): Promise<void> {
    if (this.options.autocommit) {
      await this.gitManager.initialize();
    }
    this.pushInBackground();
  }

  // Pushes the checked-out branch, or a changeset's branch, to the remote
  // in the background, when the checkout pushes its writes. A push that
  // fails is retried a few times, and then logged.
  private pushInBackground(): void {
    if (this.options.autopush) {
      void this.gitSync.push();
    }
  }

  /**
   * Populates the card cache, if it has not been populated.
   */
  public async populateCaches() {
    if (!this.cardTree.isPopulated) {
      // Only collect modules that are registered in the project configuration
      if (this.configuration.modules && this.configuration.modules.length > 0) {
        this.resources.changedModules();
      }
      await this.populateCardsCache();
    }
  }

  /**
   * Returns project name.
   */
  public get projectName(): string {
    return this.settings.name;
  }

  /**
   * Returns project prefix.
   */
  public get projectPrefix(): string {
    return this.settings.cardKeyPrefix;
  }

  /**
   * Returns all prefixes used in the project.
   * This includes both direct dependencies and transient dependencies.
   * @returns all prefixes used in the project.
   */
  public allModulePrefixes(): string[] {
    return this.cachedAllModulePrefixes;
  }

  /**
   * Returns prefixes for direct module dependencies only (from cardsConfig.json).
   * @returns prefixes for direct module dependencies.
   */
  public projectPrefixes(): string[] {
    const prefixes: string[] = [this.projectPrefix];
    const moduleNames = this.configuration.modules.map((item) => item.name);
    prefixes.push(...moduleNames);

    return prefixes;
  }

  /**
   * Refreshes caches after the module installation set has changed on disk.
   * Invalidates the module resource cache, rebuilds the all-module-prefix
   * list, and reloads template cards so the Project API reflects the new
   * module layout.
   */
  public async refreshAfterModuleChange(
    appliedModules?: string[],
  ): Promise<void> {
    this.resources.changedModules();
    this.refreshAllModulePrefixes();
    if (!appliedModules) {
      await this.populateTemplateCards();
      return;
    }
    // A module's templates are the ones whose name carries its prefix.
    const prefixes = new Set(appliedModules);
    const templateNames = this.resources
      .templates()
      .map((template) => template.fullName)
      .filter((name) => prefixes.has(resourceName(name).prefix));
    await this.populateTemplateCards(templateNames);
  }

  /**
   * Drops every card the project holds, so that the next populate reads them
   * all from disk again.
   */
  public clearCards(): void {
    this.cardTree.clear();
    for (const tree of this.templateTrees()) {
      tree.clear();
    }
  }

  /**
   * Accessor for resource handler.
   * @returns Resource handler instance.
   */
  public get resources(): ResourceHandler {
    return this.resourceHandler;
  }
}
