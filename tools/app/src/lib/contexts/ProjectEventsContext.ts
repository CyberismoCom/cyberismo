// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext } from 'react';
import type { ChangeSetEvent } from '../api/changesets';

export interface PresenceEntry {
  userId: string;
  userName: string;
  mode: 'viewing' | 'editing';
}

/**
 * A write to a card. Who made it is told only to those who may see
 * identities: the person, and the agent that wrote for them, if one did.
 */
export interface CardUpdatedEvent {
  cardKey: string;
  userId?: string;
  userName?: string;
  /** The agent, such as an MCP client, that made the write for the user. */
  agentName?: string;
}

export const ProjectEventsContext = createContext<{
  presence: Record<string, PresenceEntry[]>;
  disconnected: boolean;
  reportPresence: (
    cardKey: string | null,
    mode: PresenceEntry['mode'],
  ) => () => void;
  subscribeToCardUpdates: (
    listener: (event: CardUpdatedEvent) => void,
  ) => () => void;
  /** Lifecycle events of the project's changesets. */
  subscribeToChangeSetEvents: (
    listener: (event: ChangeSetEvent) => void,
  ) => () => void;
}>({
  presence: {},
  disconnected: false,
  reportPresence: () => () => {},
  subscribeToCardUpdates: () => () => {},
  subscribeToChangeSetEvents: () => () => {},
});
