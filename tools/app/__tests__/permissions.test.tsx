// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { ComponentType, ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import type { ProjectList } from '@cyberismo/model';

import {
  listAllows,
  useCan,
  useCanInDirectory,
  useCanWriteCard,
} from '@/lib/auth/useCan';
import { Gate } from '@/lib/auth/Gate';
import { CardWriteActionContext } from '@/lib/auth/cardWriteAction';
import { initConfig } from '@/lib/utils';

const projectsMock = vi.fn(() => ({ data: undefined as unknown }));
const paramsMock = vi.fn(() => ({}) as Record<string, string | undefined>);

vi.mock('@/lib/api', () => ({
  useAvailableProjects: () => projectsMock(),
}));

vi.mock('react-router', () => ({
  useParams: () => paramsMock(),
}));

// A reader of `read`, an editor of `edit` and an admin of `admin`, who may
// create projects.
const LIST: ProjectList = {
  projects: [
    { prefix: 'read', name: 'Read', actions: ['project.read'] },
    {
      prefix: 'edit',
      name: 'Edit',
      actions: ['project.read', 'cards.write'],
    },
    {
      prefix: 'admin',
      name: 'Admin',
      actions: ['project.read', 'cards.write', 'configuration.write'],
    },
  ],
  actions: ['projects.create'],
  multiProject: true,
};

async function loadConfig(staticMode: boolean) {
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ staticMode })),
  );
  await initConfig();
  vi.unstubAllGlobals();
}

beforeEach(async () => {
  projectsMock.mockReset();
  projectsMock.mockReturnValue({ data: LIST });
  paramsMock.mockReset();
  paramsMock.mockReturnValue({});
  await loadConfig(false);
});

afterEach(async () => {
  await loadConfig(false);
});

function probe(
  useAllowed: () => boolean,
  wrapper?: ComponentType<{ children: ReactNode }>,
) {
  function Probe() {
    return <span>{useAllowed() ? 'yes' : 'no'}</span>;
  }
  const { unmount } = render(<Probe />, { wrapper });
  const text = screen.getByText(/^(yes|no)$/).textContent;
  unmount();
  return text === 'yes';
}

describe('listAllows', () => {
  it('answers from the actions listed for the project', () => {
    expect(listAllows(LIST, 'edit', 'cards.write')).toBe(true);
    expect(listAllows(LIST, 'edit', 'configuration.write')).toBe(false);
    expect(listAllows(LIST, 'unknown', 'project.read')).toBe(false);
    expect(listAllows(undefined, 'edit', 'project.read')).toBe(false);
  });
});

describe('useCan', () => {
  it("answers for the route's project", () => {
    paramsMock.mockReturnValue({ projectPrefix: 'edit' });
    expect(probe(() => useCan('project.read'))).toBe(true);
    expect(probe(() => useCan('cards.write'))).toBe(true);
    expect(probe(() => useCan('configuration.write'))).toBe(false);

    paramsMock.mockReturnValue({ projectPrefix: 'read' });
    expect(probe(() => useCan('cards.write'))).toBe(false);
  });

  it('answers for the project it is given over the route', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'read' });
    expect(probe(() => useCan('configuration.write', 'admin'))).toBe(true);
    paramsMock.mockReturnValue({});
    expect(probe(() => useCan('cards.write', 'edit'))).toBe(true);
  });

  it('allows nothing outside a project', () => {
    expect(probe(() => useCan('project.read'))).toBe(false);
  });

  it('allows nothing while the list loads, or in a project it does not list', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'admin' });
    projectsMock.mockReturnValue({ data: undefined });
    expect(probe(() => useCan('project.read'))).toBe(false);

    projectsMock.mockReturnValue({ data: LIST });
    paramsMock.mockReturnValue({ projectPrefix: 'other' });
    expect(probe(() => useCan('project.read'))).toBe(false);
  });

  it('lets a static site only be read, whatever the list says', async () => {
    await loadConfig(true);
    paramsMock.mockReturnValue({ projectPrefix: 'admin' });
    expect(probe(() => useCan('project.read'))).toBe(true);
    expect(probe(() => useCan('cards.write'))).toBe(false);
    expect(probe(() => useCan('configuration.write'))).toBe(false);
  });
});

describe('useCanWriteCard', () => {
  it("asks cards.write in the route's project", () => {
    paramsMock.mockReturnValue({ projectPrefix: 'edit' });
    expect(probe(useCanWriteCard)).toBe(true);
    paramsMock.mockReturnValue({ projectPrefix: 'read' });
    expect(probe(useCanWriteCard)).toBe(false);
  });

  it('asks the action CardWriteActionContext gives', () => {
    const asTemplate = ({ children }: { children: ReactNode }) => (
      <CardWriteActionContext.Provider value="configuration.write">
        {children}
      </CardWriteActionContext.Provider>
    );
    paramsMock.mockReturnValue({ projectPrefix: 'edit' });
    expect(probe(useCanWriteCard, asTemplate)).toBe(false);
    paramsMock.mockReturnValue({ projectPrefix: 'admin' });
    expect(probe(useCanWriteCard, asTemplate)).toBe(true);
  });
});

describe('useCanInDirectory', () => {
  it('answers from the actions listed outside the projects', () => {
    expect(probe(() => useCanInDirectory('projects.create'))).toBe(true);
    projectsMock.mockReturnValue({ data: { ...LIST, actions: [] } });
    expect(probe(() => useCanInDirectory('projects.create'))).toBe(false);
    projectsMock.mockReturnValue({ data: undefined });
    expect(probe(() => useCanInDirectory('projects.create'))).toBe(false);
  });

  it('allows nothing on a static site', async () => {
    await loadConfig(true);
    expect(probe(() => useCanInDirectory('projects.create'))).toBe(false);
  });
});

describe('<Gate>', () => {
  it('renders children when the action is allowed', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'edit' });

    render(
      <Gate action="cards.write" fallback={<span>blocked</span>}>
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.getByText('allowed')).toBeInTheDocument();
    expect(screen.queryByText('blocked')).not.toBeInTheDocument();
  });

  it('renders fallback when the action is not allowed', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'read' });

    render(
      <Gate action="cards.write" fallback={<span>blocked</span>}>
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.queryByText('allowed')).not.toBeInTheDocument();
    expect(screen.getByText('blocked')).toBeInTheDocument();
  });

  it('renders nothing when no fallback is provided and the action is not allowed', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'edit' });

    const { container } = render(
      <Gate action="configuration.write">
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.queryByText('allowed')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });
});
