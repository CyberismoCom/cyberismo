// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import type { SSEMessage } from 'hono/streaming';
import type {
  ActorRef,
  ChangeEvent,
  ChangeSetLifecycleEvent,
} from '@cyberismo/model';

const LEASE_MS = 90_000;
const EXPIRY_INTERVAL_MS = 30_000;
const RETIRED_LEASE_MS = 15_000;

export interface PresenceEntry {
  userId: string;
  userName: string;
  mode: 'viewing' | 'editing';
}

export interface Capabilities {
  canSeeIdentity: boolean;
  canDeclareEditing: boolean;
  canSeePresence: boolean;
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
  capabilities: Capabilities;
  delivery: Delivery;
  cardKey: string | null;
  mode: PresenceEntry['mode'];
  sequence: number;
  expiresAt: number;
  retired: boolean;
  /** Last presence list serialized to this connection, for per-recipient dedup. */
  lastSent: string | null;
}

/**
 * Where the change events of one workspace come from: the project itself,
 * or one of its changesets. Each checkout has a feed of its own.
 */
export interface ChangeSource {
  subscribe(listener: (event: ChangeEvent) => void): () => void;
}

/**
 * The open subscriptions of one workspace of a project, the project itself
 * or a changeset, and the presence leases they hold.
 */
export class ProjectEvents {
  private connections = new Map<string, Connection>();
  private expiryTimer: ReturnType<typeof setInterval>;
  private unsubscribe: () => void;
  private disposed = false;

  /** Announces the cards each of `changes`' events names, whoever wrote them. */
  constructor(changes?: ChangeSource) {
    this.expiryTimer = setInterval(() => this.expire(), EXPIRY_INTERVAL_MS);
    this.expiryTimer.unref();
    this.unsubscribe =
      changes?.subscribe((event) => this.changed(event)) ?? (() => {});
  }

  connect(
    user: Connection['user'],
    capabilities: Capabilities,
    delivery: Delivery,
  ): string {
    const connectionId = randomUUID();
    // Events dropped while a request was given them hear nothing more: the
    // client connects again and gets the current ones.
    if (this.disposed) {
      delivery.close();
      return connectionId;
    }
    this.connections.set(connectionId, {
      user,
      capabilities,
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
      data: JSON.stringify({ connectionId }),
    });
    return connectionId;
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
    if (!connection.capabilities.canDeclareEditing) mode = 'viewing';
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

  // Card changes go on the wire, a removed card announced as updated; and,
  // for the project, that it moved on. Every event of the project is of a
  // write that changed it: one that committed, or, when the project does
  // not commit its writes, one that left changes not committed, also to
  // resources or settings alone, which make its changesets behind too.
  private changed(event: ChangeEvent): void {
    const cardKeys = event.changes.flatMap((change) =>
      change.kind === 'card.updated' || change.kind === 'card.removed'
        ? [change.key]
        : [],
    );
    if (cardKeys.length > 0) this.cardsUpdated(cardKeys, event.actor);
    if (event.workspace === 'main') {
      this.projectUpdated(event.commit);
    }
  }

  /**
   * Tells everyone connected that the project may have moved on: a write
   * committed, or left changes not committed when the project does not
   * commit its writes; a changeset was merged; or the project was read
   * again. Its changesets may be behind it now.
   * @param commit The project's last commit, when the write made it.
   */
  projectUpdated(commit?: string): void {
    const message = this.encode('project.updated', commit ? { commit } : {});
    for (const [connectionId] of [...this.connections]) {
      this.deliver(connectionId, message);
    }
  }

  cardsUpdated(cardKeys: string[], actor: ActorRef): void {
    for (const cardKey of new Set(cardKeys)) {
      // An agent's write names the agent too, such as the MCP client that
      // made it for the user.
      const withIdentity = this.encode('card.updated', {
        cardKey,
        userId: actor.id,
        userName: actor.name,
        ...(actor.agent && { agentName: actor.agent.name }),
      });
      const withoutIdentity = this.encode('card.updated', { cardKey });
      // Project-wide, since a page can show fields of cards it is not on.
      for (const [connectionId, connection] of [...this.connections]) {
        this.deliver(
          connectionId,
          connection.capabilities.canSeeIdentity
            ? withIdentity
            : withoutIdentity,
        );
      }
    }
  }

  /**
   * Tells everyone connected that a changeset of the project changed: it was
   * started, activated, updated, reviewed, merged or closed, for example.
   * An update in progress tells how far it is. Who did it is told only to
   * those who may see identities.
   */
  changeSetUpdated(event: ChangeSetLifecycleEvent): void {
    const told = this.changeSetMessages(event);
    for (const [connectionId, connection] of [...this.connections]) {
      this.deliver(connectionId, told(connection));
    }
  }

  /**
   * Ends every connection with `event`, the close of the changeset these
   * events follow, and disposes the events. A client that connects again
   * gets the changeset's events anew, if it is still open.
   */
  changeSetClosed(event: ChangeSetLifecycleEvent): void {
    const told = this.changeSetMessages(event);
    const connections = [...this.connections.values()];
    this.connections.clear();
    for (const connection of connections) {
      if (connection.retired) continue;
      try {
        connection.delivery.terminate(told(connection));
      } catch {
        /* already closed */
      }
    }
    this.dispose();
  }

  // The changeset.updated message for `event`, as each connection is told
  // it.
  private changeSetMessages(event: ChangeSetLifecycleEvent) {
    const { id, action, at, actor, progress } = event;
    const change = { id, action, at, ...(progress && { progress }) };
    const withIdentity = this.encode('changeset.updated', {
      ...change,
      userId: actor.id,
      userName: actor.name,
    });
    const withoutIdentity = this.encode('changeset.updated', change);
    return (connection: Connection) =>
      connection.capabilities.canSeeIdentity ? withIdentity : withoutIdentity;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    clearInterval(this.expiryTimer);
    const connections = [...this.connections.values()];
    this.connections.clear();
    for (const connection of connections) {
      this.closeQuietly(connection);
    }
  }

  private users(cardKey: string): PresenceEntry[] {
    const users = new Map<string, PresenceEntry>();
    for (const { user, cardKey: key, mode } of this.connections.values()) {
      if (key !== cardKey) continue;
      if (!users.has(user.id) || mode === 'editing') {
        users.set(user.id, { userId: user.id, userName: user.name, mode });
      }
    }
    // Sorted so identical occupancy always serializes the same way, which
    // the per-recipient dedup in presenceUpdated() depends on.
    return [...users.values()].sort((a, b) => a.userId.localeCompare(b.userId));
  }

  private presenceUpdated(cardKey: string): void {
    const users = this.users(cardKey);
    const serialized = JSON.stringify(users);
    const message = this.encode('presence.updated', { cardKey, users });
    for (const [connectionId, connection] of this.onCard(cardKey)) {
      // Presence exists to keep editors from colliding, so a reader has no use
      // for it and is not told who else is here. Readers still declare their
      // own presence, which is why users() keeps them: editors see readers.
      if (!connection.capabilities.canSeePresence) continue;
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

  private closeQuietly(connection: Connection): void {
    if (connection.retired) return;
    try {
      connection.delivery.close();
    } catch {
      /* already closed */
    }
  }
}
