// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('react-router', () => ({
  useParams: () => ({}),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/lib/api/notices', () => ({
  useNotices: () => ({ data: [{ from: 'Cyberismo', text: 'Maintenance' }] }),
}));
vi.mock('@/lib/api/projects', () => ({
  useAvailableProjects: () => ({ data: { projects: [] }, isLoading: false }),
}));
vi.mock('@/lib/auth', () => ({ useCanInDirectory: () => false }));
vi.mock('@/lib/hooks', () => ({ useAppSelector: () => ({}) }));
vi.mock('@/components/modals/CreateProjectModal', () => ({
  CreateProjectModal: () => null,
}));

import ProjectSelectionPage from '@/pages/ProjectSelectionPage';

describe('ProjectSelectionPage', () => {
  // The dialog hides the page behind it from assistive technology.
  it("shows the instance's notices inside the project dialog", () => {
    render(<ProjectSelectionPage />);
    const notice = within(screen.getByRole('dialog')).getByRole('status');
    expect(notice).toHaveTextContent('Maintenance');
  });
});
