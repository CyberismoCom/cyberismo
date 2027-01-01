// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Clean } from './clean.js';
import { Export } from './export.js';
import { Modules } from './modules.js';
import { Versions } from './versions.js';
import { Cards } from './cards/cards.js';
import { TemplateCards } from './cards/template-cards.js';
import type { CardWrites } from './cards/writes.js';
import { Render } from './render.js';
import { Queries } from './queries.js';
import { Changes } from './changes.js';
import { Resources } from './resources.js';
import { Settings } from './settings.js';
import type { Checkout, CheckoutOptions } from '../state/checkout/checkout.js';
import type { ActorRef } from '@cyberismo/model';
import { runWithCommitContext } from '../infra/tx/commit-context.js';
import type { CommitIdentity, WriteFrame } from '../infra/tx/tx-record.js';
import { setCheckout } from '../state/checkout/internal.js';
import { requires, type Permits } from './authorization.js';
import { containerOf } from '../domain/cards/index.js';

/** How a workspace's checkout is opened. */
export type WorkspaceOptions = CheckoutOptions;

/**
 * One actor's handle over a shared checkout. Writes through it are the
 * actor's, and every operation through it is first checked against the
 * host's permits for the actor. It holds no state of its own and is never
 * disposed.
 */
export class Workspace {
  readonly #checkout: Checkout;
  private readonly frame: WriteFrame;
  private cardsFacade?: Cards;
  private templateCardsFacade?: TemplateCards;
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
    private readonly permits: Permits,
    public readonly identity: CommitIdentity | undefined,
  ) {
    this.#checkout = checkout;
    this.frame = { actor, identity };
    setCheckout(this, checkout);
  }

  /**
   * A handle over `checkout` for `actor`.
   * @internal
   * @param checkout Checkout the handle works on.
   * @param actor Who acts through the handle.
   * @param permits The host's policy for the actor on this project.
   * @param identity Git author of the actor's commits; unset lets git
   *   resolve it.
   */
  public static over(
    checkout: Checkout,
    actor: ActorRef,
    permits: Permits,
    identity?: CommitIdentity,
  ): Workspace {
    return new Workspace(checkout, actor, permits, identity);
  }

  /** Card operations, as this handle's actor. */
  get cards(): Cards {
    this.cardsFacade ??= new Cards(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.cardsFacade;
  }

  /** Writes to the cards of the project's templates, as this handle's actor. */
  get templateCards(): TemplateCards {
    this.templateCardsFacade ??= new TemplateCards(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.templateCardsFacade;
  }

  /**
   * The card writes of the container that holds `cardKey`: `templateCards`
   * for a template card, `cards` otherwise, so a card no tree holds is
   * refused by `cards` as not found. For hosts that write a card by its key
   * alone.
   */
  @requires('project.read')
  public async cardsOf(cardKey: string | undefined): Promise<CardWrites> {
    // Under a read lock, so a reload does not hide the card for a moment.
    const container =
      cardKey === undefined
        ? undefined
        : await this.#checkout.lock.read(async () =>
            containerOf(this.#checkout, cardKey),
          );
    return container === 'templates' ? this.templateCards : this.cards;
  }

  /** Project settings, as this handle's actor. */
  get settings(): Settings {
    this.settingsFacade ??= new Settings(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.settingsFacade;
  }

  /** Resource changes, as this handle's actor. */
  get changes(): Changes {
    this.changesFacade ??= new Changes(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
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
      this.permits,
    );
    return this.resourcesFacade;
  }

  /** Queries and logic programs. */
  get queries(): Queries {
    this.queriesFacade ??= new Queries(this.#checkout, this.permits);
    return this.queriesFacade;
  }

  /** Exports of cards and the project. */
  get export(): Export {
    this.exportFacade ??= new Export(this.#checkout, this.permits);
    return this.exportFacade;
  }

  /** Dormant field values, as this handle's actor. */
  get clean(): Clean {
    this.cleanFacade ??= new Clean(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.cleanFacade;
  }

  /** Version bumps and publishing, as this handle's actor. */
  get versions(): Versions {
    this.versionsFacade ??= new Versions(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.versionsFacade;
  }

  /** Card content rendering. */
  get render(): Render {
    this.renderFacade ??= new Render(this.#checkout, this.permits);
    return this.renderFacade;
  }

  /** Modules and hubs, as this handle's actor. */
  get modules(): Modules {
    this.modulesFacade ??= new Modules(
      this.#checkout,
      this.actor,
      this.identity,
      this.permits,
    );
    return this.modulesFacade;
  }

  /** Path of the project. */
  get path(): string {
    return this.#checkout.basePath;
  }

  /**
   * Checks the schema version compatibility.
   * @returns
   *    isCompatible - true if compatible; false otherwise
   *    message - optional message related to compatibility.
   */
  @requires('project.read')
  public checkSchemaVersion(): { isCompatible: boolean; message?: string } {
    return this.#checkout.configuration.checkSchemaVersion();
  }

  /**
   * Execute multiple commands as a single atomic write transaction.
   * All inner @write/@read calls reuse the same lock context, and each is
   * checked against the handle's permits.
   * Git commit fires once on success; rollback on any error.
   */
  public async atomic<T>(fn: () => Promise<T>, message: string): Promise<T> {
    const run = () => this.#checkout.lock.write(this.frame, fn);
    return runWithCommitContext({ message }, run);
  }

  /**
   * Execute multiple commands under a consistent read snapshot.
   * All inner @read calls reuse the same lock context, and each is checked
   * against the handle's permits. Writers are blocked for the duration.
   */
  public async consistent<T>(fn: () => Promise<T>): Promise<T> {
    return this.#checkout.lock.read(fn);
  }
}
