// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Clean } from './clean.js';
import { Export } from './export.js';
import { Modules } from './modules.js';
import { Versions } from './versions.js';
import { Cards } from './cards.js';
import { Render } from './render.js';
import { Queries } from './queries.js';
import { Changes } from './changes.js';
import { Resources } from './resources.js';
import { Settings } from './settings.js';
import type { Checkout, OpenOptions } from '../state/checkout/checkout.js';
import type { ActorRef, CommitIdentity } from '@cyberismo/model';
import { runWithCommitContext } from '../infra/tx/commit-context.js';
import type { WriteFrame } from '../infra/tx/tx-record.js';
import { setCheckout } from '../state/checkout/internal.js';

/** How a workspace's checkout is opened. */
export type WorkspaceOptions = OpenOptions;

// Makes a handle whose writes pass a gate; set by Workspace, which alone
// may call its constructor.
let makeReplaying: (
  checkout: Checkout,
  actor: ActorRef,
  identity: CommitIdentity | undefined,
  pass: symbol,
) => Workspace;

/**
 * One actor's handle over a shared checkout. Writes through it are the
 * actor's. It holds no state of its own and is never disposed.
 */
export class Workspace {
  readonly #checkout: Checkout;
  private readonly frame: WriteFrame;
  private cardsFacade?: Cards;
  private settingsFacade?: Settings;
  private changesFacade?: Changes;
  private resourcesFacade?: Resources;
  private queriesFacade?: Queries;
  private exportFacade?: Export;
  private cleanFacade?: Clean;
  private versionsFacade?: Versions;
  private renderFacade?: Render;
  private modulesFacade?: Modules;

  private constructor(
    checkout: Checkout,
    public readonly actor: ActorRef,
    public readonly identity: CommitIdentity | undefined,
    pass?: symbol,
  ) {
    this.#checkout = checkout;
    this.frame = { actor, identity, ...(pass && { pass }) };
    setCheckout(this, checkout);
  }

  /**
   * A handle over `checkout` for `actor`.
   * @internal
   * @param checkout Checkout the handle works on.
   * @param actor Who acts through the handle.
   * @param identity Git author of the actor's commits; unset lets git
   *   resolve it.
   */
  public static over(
    checkout: Checkout,
    actor: ActorRef,
    identity?: CommitIdentity,
  ): Workspace {
    return new Workspace(checkout, actor, identity);
  }

  static {
    makeReplaying = (checkout, actor, identity, pass) =>
      new Workspace(checkout, actor, identity, pass);
  }

  /** Card operations, as this handle's actor. */
  get cards(): Cards {
    this.cardsFacade ??= new Cards(this.#checkout, this.actor, this.identity);
    return this.cardsFacade;
  }

  /** Project settings, as this handle's actor. */
  get settings(): Settings {
    this.settingsFacade ??= new Settings(
      this.#checkout,
      this.actor,
      this.identity,
    );
    return this.settingsFacade;
  }

  /** Resource changes, as this handle's actor. */
  get changes(): Changes {
    this.changesFacade ??= new Changes(
      this.#checkout,
      this.actor,
      this.identity,
    );
    return this.changesFacade;
  }

  /** Resources, as this handle's actor. */
  get resources(): Resources {
    this.resourcesFacade ??= new Resources(
      this.#checkout,
      this.changes,
      this.actor,
      this.identity,
    );
    return this.resourcesFacade;
  }

  /** Queries and logic programs. */
  get queries(): Queries {
    this.queriesFacade ??= new Queries(this.#checkout);
    return this.queriesFacade;
  }

  /** Exports of cards and the project. */
  get export(): Export {
    this.exportFacade ??= new Export(this.#checkout);
    return this.exportFacade;
  }

  /** Dormant field values, as this handle's actor. */
  get clean(): Clean {
    this.cleanFacade ??= new Clean(this.#checkout, this.actor, this.identity);
    return this.cleanFacade;
  }

  /** Version bumps and publishing, as this handle's actor. */
  get versions(): Versions {
    this.versionsFacade ??= new Versions(
      this.#checkout,
      this.actor,
      this.identity,
    );
    return this.versionsFacade;
  }

  /** Card content rendering. */
  get render(): Render {
    this.renderFacade ??= new Render(this.#checkout);
    return this.renderFacade;
  }

  /** Modules and hubs, as this handle's actor. */
  get modules(): Modules {
    this.modulesFacade ??= new Modules(
      this.#checkout,
      this.actor,
      this.identity,
    );
    return this.modulesFacade;
  }

  /** Path of the project. */
  get path(): string {
    return this.#checkout.basePath;
  }

  /**
   * The id of the changeset the handle works in; undefined when it works
   * in the project itself.
   */
  get changeSet(): string | undefined {
    return this.#checkout.changeSet?.id;
  }

  /**
   * Checks the schema version compatibility.
   * @returns
   *    isCompatible - true if compatible; false otherwise
   *    message - optional message related to compatibility.
   */
  public checkSchemaVersion(): { isCompatible: boolean; message?: string } {
    return this.#checkout.configuration.checkSchemaVersion();
  }

  /**
   * Execute multiple commands as a single atomic write transaction.
   * All inner @write/@read calls reuse the same lock context.
   * Git commit fires once on success; rollback on any error.
   */
  public async atomic<T>(fn: () => Promise<T>, message: string): Promise<T> {
    const run = () => this.#checkout.lock.write(this.frame, fn);
    return runWithCommitContext({ message }, run);
  }

  /**
   * Execute multiple commands under a consistent read snapshot.
   * All inner @read calls reuse the same lock context.
   * Writers are blocked for the duration.
   */
  public async consistent<T>(fn: () => Promise<T>): Promise<T> {
    return this.#checkout.lock.read(fn);
  }
}

/**
 * A handle whose writes pass the gate that `pass` opens: for the writes
 * that a rebuild of a changeset makes again, as their original actor. Not
 * a member of Workspace, and not exported from the package, so that only
 * the rebuild can make one.
 * @param checkout Checkout of the changeset.
 * @param actor Who made the original writes.
 * @param identity Git author of the original writes.
 * @param pass Token of the gate the rebuild holds.
 */
export function replayingWorkspace(
  checkout: Checkout,
  actor: ActorRef,
  identity: CommitIdentity | undefined,
  pass: symbol,
): Workspace {
  return makeReplaying(checkout, actor, identity, pass);
}
