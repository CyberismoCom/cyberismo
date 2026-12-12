// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import type { SSEMessage } from 'hono/streaming';
import {
  PROJECT_ACTIONS,
  type ActorRef,
  type ChangeEvent,
  type ProjectAction,
} from '@cyberismo/model';
import {
  allowedActions,
  allows,
  type CardContainer,
  type Permits,
} from '@cyberismo/data-handler';

const LEASE_MS = 90_000;
const EXPIRY_INTERVAL_MS = 30_000;
const RETIRED_LEASE_MS = 15_000;

export interface PresenceEntry {
  userId: string;
  userName: string;
  mode: 'viewing' | 'editing';
}

/** The socket one connection's client is written to. A retired connection
 * must not be written to at all; `deliver` and `closeQuietly` enforce that,
 * since the route has already ended the stream by then. */
export interface Delivery {
  send(message: SSEMessage): void;
  close(): void;
  terminate(message: SSEMessage): void;
}

interface Connection {
  user: { id: string; name: string };
  /**
   * What the user may do in the project, asked each time it matters, so a
   * freeze or a withdrawn grant reaches a connection that is already open.
   */
  permits: Permits;
  delivery: Delivery;
  cardKey: string | null;
  mode: PresenceEntry['mode'];
  sequence: number;
  expiresAt: number;
  retired: boolean;
  /** Last presence list serialized to this connection, for per-recipient dedup. */
  lastSent: string | null;
}

/** Where a project's change events come from. */
export interface ChangeSource {
  subscribe(listener: (event: ChangeEvent) => void): () => void;
}

/** The open subscriptions of one project and the presence leases they hold. */
export class ProjectEvents {
  private connections = new Map<string, Connection>();
  // Where each card looked up was kept, for when the project no longer
  // knows: a removed card is announced after its key is released, and the
  // cards reload. A key never moves between project and templates.
  private containers = new Map<string, CardContainer>();
  private expiryTimer: ReturnType<typeof setInterval>;
  private unsubscribe: () => void;

  /**
   * Announces the cards each of `changes`' events names, whoever wrote them.
   * @param containerOf Where the project keeps a card, undefined when it
   *   holds none: tells template cards from project cards, whose writers
   *   collaborate on them. No card is known without it.
   */
  constructor(
    changes?: ChangeSource,
    private readonly containerOf: (
      cardKey: string,
    ) => CardContainer | undefined = () => undefined,
  ) {
    this.expiryTimer = setInterval(() => this.expire(), EXPIRY_INTERVAL_MS);
    this.expiryTimer.unref();
    this.unsubscribe =
      changes?.subscribe((event) => this.changed(event)) ?? (() => {});
  }

  /** @returns The connection's handle and the actions its `ready` reported. */
  connect(
    user: Connection['user'],
    permits: Permits,
    delivery: Delivery,
  ): { connectionId: string; actions: ProjectAction[] } {
    const connectionId = randomUUID();
    // In the project list's order, as the app compares them with it.
    const actions = allowedActions(permits, PROJECT_ACTIONS);
    this.connections.set(connectionId, {
      user,
      permits,
      delivery,
      cardKey: null,
      mode: 'viewing',
      sequence: -1,
      expiresAt: 0,
      retired: false,
      lastSent: null,
    });
    // EventSource cannot read response headers, so the stream is the only
    // way back with a connection handle.
    this.deliver(connectionId, {
      event: 'ready',
      data: JSON.stringify({ connectionId, actions }),
    });
    return { connectionId, actions };
  }

  update(
    connectionId: string,
    userId: string,
    sequence: number,
    cardKey: string | null,
    mode: PresenceEntry['mode'],
  ): boolean {
    const connection = this.connections.get(connectionId);
    if (!connection || connection.retired || connection.user.id !== userId) {
      return false;
    }
    // Monotonic per connection, so a delayed request cannot undo a newer one.
    if (sequence <= connection.sequence) return true;
    // Coerced rather than rejected: a fake editing warning deters others from editing.
    if (!this.collaborates(connection, this.kindOf(cardKey))) mode = 'viewing';
    if (connection.cardKey === cardKey && connection.mode === mode) {
      connection.sequence = sequence;
      connection.expiresAt = Date.now() + LEASE_MS;
      return true;
    }
    this.applyMove(connection, sequence, cardKey, mode, Date.now());
    return true;
  }

  private applyMove(
    connection: Connection,
    sequence: number,
    cardKey: string | null,
    mode: PresenceEntry['mode'],
    now: number,
  ): void {
    const previous = connection.cardKey;
    if (previous !== cardKey) connection.lastSent = null;
    Object.assign(connection, {
      sequence,
      cardKey,
      mode,
      expiresAt: now + LEASE_MS,
    });
    if (previous) this.presenceUpdated(previous);
    if (cardKey && cardKey !== previous) this.presenceUpdated(cardKey);
  }

  disconnect(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    this.connections.delete(connectionId);
    this.closeQuietly(connection);
    if (connection.cardKey) this.presenceUpdated(connection.cardKey);
  }

  // `users()` dedups by user id, so a retiring connection's entry can outlive
  // its socket without observers seeing a change.
  retire(connectionId: string): void {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    connection.retired = true;
    // The entry only has to bridge the client's reconnect. Left on its full
    // lease it would go on reporting the card and mode held at retirement,
    // and `editing` wins in users(), so it would mask the live entry the
    // replacement declares.
    connection.expiresAt = Math.min(
      connection.expiresAt,
      Date.now() + RETIRED_LEASE_MS,
    );
  }

  // Only card changes go on the wire; a removed card is announced as updated.
  private changed(event: ChangeEvent): void {
    const cardKeys = event.changes.flatMap((change) =>
      change.kind === 'card.updated' || change.kind === 'card.removed'
        ? [change.key]
        : [],
    );
    if (cardKeys.length > 0) this.cardsUpdated(cardKeys, event.actor);
    for (const change of event.changes) {
      if (change.kind === 'card.removed') this.containers.delete(change.key);
    }
  }

  cardsUpdated(cardKeys: string[], actor: ActorRef): void {
    for (const cardKey of new Set(cardKeys)) {
      const withIdentity = this.encode('card.updated', {
        cardKey,
        userId: actor.id,
        userName: actor.name,
      });
      const withoutIdentity = this.encode('card.updated', { cardKey });
      const container = this.kindOf(cardKey);
      // Project-wide, since a page can show fields of cards it is not on.
      for (const [connectionId, connection] of [...this.connections]) {
        this.deliver(
          connectionId,
          this.collaborates(connection, container)
            ? withIdentity
            : withoutIdentity,
        );
      }
    }
  }

  dispose(): void {
    this.unsubscribe();
    clearInterval(this.expiryTimer);
    const connections = [...this.connections.values()];
    this.connections.clear();
    for (const connection of connections) {
      this.closeQuietly(connection);
    }
  }

  private users(
    cardKey: string,
    container: CardContainer | undefined,
  ): PresenceEntry[] {
    const users = new Map<string, PresenceEntry>();
    for (const connection of this.connections.values()) {
      const { user, cardKey: key } = connection;
      if (key !== cardKey) continue;
      // An editing declaration lapses with the right to change cards.
      const mode = this.collaborates(connection, container)
        ? connection.mode
        : 'viewing';
      if (!users.has(user.id) || mode === 'editing') {
        users.set(user.id, { userId: user.id, userName: user.name, mode });
      }
    }
    // Sorted so identical occupancy always serializes the same way, which
    // the per-recipient dedup in presenceUpdated() depends on.
    return [...users.values()].sort((a, b) => a.userId.localeCompare(b.userId));
  }

  private presenceUpdated(cardKey: string): void {
    // Asked once, so every connection gets the same answer.
    const container = this.kindOf(cardKey);
    const users = this.users(cardKey, container);
    const serialized = JSON.stringify(users);
    const message = this.encode('presence.updated', { cardKey, users });
    for (const [connectionId, connection] of this.onCard(cardKey)) {
      // Presence exists to keep those who change cards from colliding, so a
      // user who may not change them has no use for it and is not told who
      // else is here. Such users still declare their own presence, which is
      // why users() keeps them: those who change cards see them.
      if (!this.collaborates(connection, container)) continue;
      if (connection.lastSent === serialized) continue;
      this.deliver(connectionId, message);
      connection.lastSent = serialized;
    }
  }

  // Presence is delivered per card.
  private onCard(cardKey: string): [string, Connection][] {
    return [...this.connections].filter(([, c]) => c.cardKey === cardKey);
  }

  private encode(event: string, data: unknown): SSEMessage {
    return { event, data: JSON.stringify(data) };
  }

  private deliver(connectionId: string, message: SSEMessage): void {
    const connection = this.connections.get(connectionId);
    // onCard() still yields a retired connection: it keeps its cardKey so the
    // occupant list does not change while its replacement connects.
    if (!connection || connection.retired) return;
    if (!allows(connection.permits, { action: 'project.read' })) {
      this.disconnect(connectionId);
      return;
    }
    try {
      connection.delivery.send(message);
    } catch {
      this.disconnect(connectionId);
    }
  }

  private expire(): void {
    for (const [connectionId, connection] of this.connections) {
      if (connection.expiresAt > Date.now()) continue;
      if (!connection.retired && !connection.cardKey) continue;
      const cardKey = connection.cardKey;
      if (connection.retired) this.connections.delete(connectionId);
      else connection.cardKey = null;
      if (cardKey) this.presenceUpdated(cardKey);
    }
  }

  // Where the card is kept, as the project says now or, if it no longer
  // holds the card, as it last said.
  private kindOf(cardKey: string | null): CardContainer | undefined {
    if (cardKey === null) return undefined;
    const container = this.containerOf(cardKey);
    if (container) this.containers.set(cardKey, container);
    return container ?? this.containers.get(cardKey);
  }

  /**
   * Whether the connection's user may change a card kept in `container`,
   * which is what seeing who else is on it, and saying that they edit it,
   * is for: `cards.write` on a project card, `configuration.write` on a
   * template card. A card of no known kind needs both, so not knowing it
   * never lets in someone the card's kind would not.
   */
  private collaborates(
    connection: Connection,
    container: CardContainer | undefined,
  ) {
    const may = (action: ProjectAction) =>
      allows(connection.permits, { action });
    if (container === 'project') return may('cards.write');
    if (container === 'templates') return may('configuration.write');
    return may('cards.write') && may('configuration.write');
  }

  private closeQuietly(connection: Connection): void {
    if (connection.retired) return;
    try {
      connection.delivery.close();
    } catch {
      /* already closed */
    }
  }
}
