// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextType, ReactNode } from 'react';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter, Route, Routes } from 'react-router';
import type * as ChangeSetsModule from '@/lib/api/changesets';
import type { ChangeList } from '@cyberismo/model';
import {
  ProjectEventsContext,
  type CardUpdatedEvent,
} from '@/lib/contexts/ProjectEventsContext';
import {
  AGENT_PRESENCE_MS,
  useAgentActivity,
  type AgentWrite,
} from '@/lib/api/agent-activity';
import { useCardUpdates } from '@/lib/api/card-updates';
import PresenceIndicator from '@/components/PresenceIndicator';
import { AgentChangeAlert } from '@/components/card/AgentChangeAlert';
import rootReducer from '@/lib/slices';
import t from '@/locales/en/translation.json';
import { formatTime } from '@/lib/changeReview';
import { ann, card, me, op } from './helpers/changes';

configure({ testIdAttribute: 'data-cy' });

const currentUser = vi.hoisted(() => ({
  id: 'me',
  name: 'Me Myself',
  role: 'editor',
}));
vi.mock('@/lib/api/user', () => ({ useUser: () => ({ user: currentUser }) }));

const state = vi.hoisted(() => ({ changes: undefined as unknown }));
vi.mock('@/lib/api/changesets', async (importOriginal) => ({
  ...(await importOriginal<typeof ChangeSetsModule>()),
  useChangeSet: (id?: string | null) => ({
    data: id ? { id, status: 'active' } : undefined,
  }),
  useChangeList: (id?: string | null) => ({
    data: id ? state.changes : undefined,
    loadError: undefined,
  }),
}));

// The card writes that the test tells, as the event stream would.
let listeners: Set<(event: CardUpdatedEvent) => void>;
const tell = (event: CardUpdatedEvent) =>
  act(() => listeners.forEach((listener) => listener(event)));

function eventsWrapper() {
  const store = configureStore({ reducer: rootReducer });
  // The events that the hooks here follow; the rest are not used.
  const events = {
    presence: {},
    disconnected: false,
    reportPresence: () => () => {},
    subscribeToCardUpdates: (listener: (event: CardUpdatedEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as ContextType<typeof ProjectEventsContext>;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <ProjectEventsContext.Provider value={events}>
        {children}
      </ProjectEventsContext.Provider>
    </Provider>
  );
  return { store, wrapper };
}

const agentWrite = {
  cardKey: 'TST_1',
  userId: 'me',
  userName: 'Me Myself',
  agentName: 'Claude Code',
};

beforeEach(() => {
  listeners = new Set();
  state.changes = undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useAgentActivity', () => {
  it('keeps the latest write of each agent to the open card', () => {
    const { wrapper } = eventsWrapper();
    const hook = renderHook(() => useAgentActivity('TST_1'), { wrapper });
    expect(hook.result.current).toEqual({ latest: undefined, present: [] });

    // A person's write, and a write to another card, are not an agent's.
    tell({ cardKey: 'TST_1', userId: 'bob', userName: 'Bob' });
    tell({ ...agentWrite, cardKey: 'TST_2' });
    expect(hook.result.current.latest).toBeUndefined();

    tell(agentWrite);
    tell({ ...agentWrite, agentName: 'Other agent' });
    tell(agentWrite);
    const { latest, present } = hook.result.current;
    expect(latest?.actor).toEqual({
      kind: 'user',
      id: 'me',
      name: 'Me Myself',
      agent: { name: 'Claude Code' },
    });
    expect(present.map((write) => write.actor.agent.name)).toEqual([
      'Other agent',
      'Claude Code',
    ]);
  });

  it('stops showing an agent as on the card a while after its last write', () => {
    vi.useFakeTimers();
    const { wrapper } = eventsWrapper();
    const hook = renderHook(() => useAgentActivity('TST_1'), { wrapper });
    tell(agentWrite);
    act(() => vi.advanceTimersByTime(AGENT_PRESENCE_MS - 1));
    expect(hook.result.current.present).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1));
    expect(hook.result.current.present).toEqual([]);
    // The card still tells that the agent changed it.
    expect(hook.result.current.latest?.actor.agent.name).toBe('Claude Code');
  });

  it('starts again with no writes on another card', () => {
    const { wrapper } = eventsWrapper();
    const hook = renderHook(({ key }) => useAgentActivity(key), {
      wrapper,
      initialProps: { key: 'TST_1' },
    });
    tell(agentWrite);
    hook.rerender({ key: 'TST_2' });
    expect(hook.result.current).toEqual({ latest: undefined, present: [] });
  });
});

// That the event stream brings the agent's name, and the warning while the
// user edits, are tested with the real stream in projectEvents.test.tsx.
describe('useCardUpdates of an agent write while the user views the card', () => {
  // The project's paths come from the URL.
  beforeEach(() =>
    window.history.replaceState({}, '', '/projects/TST/cards/TST_1'),
  );
  const notifications = (store: ReturnType<typeof eventsWrapper>['store']) =>
    store.getState().notifications.notifications;

  it('leaves it to the card where the card shows agent writes', () => {
    const { store, wrapper } = eventsWrapper();
    renderHook(
      () =>
        useCardUpdates('TST_1', 'viewing', undefined, {
          cardShowsAgentWrites: true,
        }),
      { wrapper },
    );
    tell({ ...agentWrite, userId: 'bob', userName: 'Bob' });
    expect(notifications(store)).toEqual([]);
  });

  it('tells of it elsewhere, as in the template card editor', () => {
    const { store, wrapper } = eventsWrapper();
    renderHook(() => useCardUpdates('TST_1', 'viewing'), { wrapper });
    tell({ ...agentWrite, userId: 'bob', userName: 'Bob' });
    expect(notifications(store)).toEqual([
      expect.objectContaining({
        type: 'info',
        message: 'Claude Code, agent for Bob updated this card',
      }),
    ]);
  });
});

const write: AgentWrite = {
  key: 'me/agent/Claude Code',
  actor: { ...me, agent: { name: 'Claude Code' } },
  at: '2026-12-04T10:42:00.000Z',
};
const time = formatTime(write.at, 'en');

describe('PresenceIndicator', () => {
  it('shows an agent as editing with its mark, also one of the user', async () => {
    render(
      <PresenceIndicator
        presence={[
          { userId: 'me', userName: 'Me Myself', mode: 'viewing' },
          { userId: 'bob', userName: 'Bob Builder', mode: 'viewing' },
        ]}
        agents={[write]}
        currentUserId="me"
      />,
    );
    expect(screen.getByText('BB')).toBeInTheDocument();
    expect(screen.queryByText('MM')).not.toBeInTheDocument();
    const mark = screen.getByRole('img', {
      name: t.changeset.agent.mark,
    });
    fireEvent.mouseOver(mark);
    expect(
      await screen.findByText('Editing: Claude Code, agent for Me Myself'),
    ).toBeInTheDocument();
  });

  it('shows nothing with no one else and no agent', () => {
    const { container } = render(
      <PresenceIndicator
        presence={[{ userId: 'me', userName: 'Me Myself', mode: 'editing' }]}
        currentUserId="me"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AgentChangeAlert', () => {
  const renderAt = (path: string) => {
    const store = configureStore({ reducer: rootReducer });
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/projects/:projectPrefix/cards/:key"
              element={<AgentChangeAlert cardKey="TST_1" write={write} />}
            />
            <Route
              path="/projects/:projectPrefix/changesets/:changeSetId/cards/:key"
              element={<AgentChangeAlert cardKey="TST_1" write={write} />}
            />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    return { store };
  };

  it('tells what the agent did in the changeset, with a way to highlight the changes', () => {
    const byAgent = op('op2', write.actor);
    state.changes = {
      cards: [
        card('TST_1', {
          ops: [op('op1'), { ...byAgent, summary: 'Edit content' }],
        }),
      ],
    } as unknown as ChangeList;
    const { store } = renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    const alert = screen.getByTestId('agentChangeAlert');
    expect(alert).toHaveTextContent(
      `Claude Code, an agent for Me Myself, changed this card in the changeset at ${time}. Edit content. Show changes`,
      { normalizeWhitespace: true },
    );
    // The changes to the card can be undone from here, as in the review.
    expect(screen.getByTestId('agentChangeUndo')).toHaveTextContent(
      t.changeset.agent.undo,
    );
    expect(alert).toHaveAttribute('role', 'status');
    fireEvent.click(screen.getByTestId('agentChangeShow'));
    expect(store.getState().changeReview.highlight).toEqual({
      'TST/cs000001': true,
    });
    // With the changes highlighted, the card shows them itself.
    expect(screen.queryByTestId('agentChangeShow')).toBeNull();
  });

  it.each([
    ['another person', ann],
    ['the person of the agent', me],
    ['another agent of the person', { ...me, agent: { name: 'Other agent' } }],
  ])('says nothing of a change that %s made last', (_, actor) => {
    state.changes = {
      cards: [
        card('TST_1', { ops: [op('op2', write.actor), op('op3', actor)] }),
      ],
    } as unknown as ChangeList;
    renderAt('/projects/TST/changesets/cs000001/cards/TST_1');
    expect(screen.getByTestId('agentChangeAlert')).not.toHaveTextContent(
      'Change op',
    );
  });

  it('has no review to link to in the project', () => {
    renderAt('/projects/TST/cards/TST_1');
    expect(screen.getByTestId('agentChangeAlert').textContent?.trim()).toBe(
      `Claude Code, an agent for Me Myself, changed this card at ${time}.`,
    );
    expect(screen.queryByTestId('agentChangeShow')).not.toBeInTheDocument();
    expect(screen.queryByTestId('agentChangeUndo')).not.toBeInTheDocument();
  });
});
