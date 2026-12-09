// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

const push = vi.fn();
vi.mock('@/lib/hooks', () => ({
  useAppRouter: () => ({ push }),
}));

vi.mock('react-redux', () => ({
  useDispatch: () => vi.fn(),
}));

vi.mock('react-router', () => ({
  useParams: () => ({ projectPrefix: 'proj' }),
}));

let actions: string[] = [];
vi.mock('@/lib/api', () => ({
  useResourceTree: () => ({ resourceTree: [] }),
  useAvailableProjects: () => ({
    data: { projects: [{ prefix: 'proj', name: 'Proj', actions }] },
  }),
}));

vi.mock('@/lib/api/project', () => ({
  useProject: () => ({
    project: { name: 'Test Project' },
    moveCard: vi.fn(),
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));

type TreeProps = {
  onBackClick?: () => void;
  onMove?: unknown;
  title?: string;
};
let baseTreeProps: TreeProps = {};
vi.mock('@/components/BaseTreeComponent', () => ({
  BaseTreeComponent: (props: TreeProps) => {
    baseTreeProps = props;
    return null;
  },
}));

import ConfigMenu from '@/components/ConfigMenu';

describe('ConfigMenu back button', () => {
  beforeEach(() => {
    push.mockClear();
    baseTreeProps = {};
  });

  it('navigates to the project-scoped cards route when back is triggered', () => {
    render(<ConfigMenu />);

    expect(baseTreeProps.title).toBe('Configuration - Test Project');
    expect(baseTreeProps.onBackClick).toBeInstanceOf(Function);

    baseTreeProps.onBackClick?.();

    expect(push).toHaveBeenCalledWith('/workspaces/proj/cards');
  });
});

describe('ConfigMenu moves', () => {
  beforeEach(() => {
    baseTreeProps = {};
  });

  it('lets the tree be rearranged only with configuration.write', () => {
    actions = ['project.read', 'cards.write'];
    render(<ConfigMenu />);
    expect(baseTreeProps.onMove).toBeUndefined();

    actions = ['project.read', 'configuration.write'];
    render(<ConfigMenu />);
    expect(baseTreeProps.onMove).toBeInstanceOf(Function);
  });
});
