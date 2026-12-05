// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext } from 'react';
import type { ChangeSetLifecycleEvent } from '@cyberismo/model';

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

/**
 * A lifecycle event of a changeset as the event stream tells it: who did it
 * only to those who may see identities.
 */
export type ChangeSetEvent = Omit<
  ChangeSetLifecycleEvent,
  'project' | 'actor'
> & {
  userId?: string;
  userName?: string;
};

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
}>({
  presence: {},
  disconnected: false,
  reportPresence: () => () => {},
  subscribeToCardUpdates: () => () => {},
});
