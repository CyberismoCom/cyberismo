// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { InstanceSettings } from '@cyberismo/model';

const SETTINGS: InstanceSettings = {
  readOnly: false,
  announcement: 'Hello',
  projects: {},
};
const settings = vi.fn((): { data?: InstanceSettings; error?: Error } => ({
  data: SETTINGS,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }));
vi.mock('@/lib/auth', () => ({ useCanManageInstanceSettings: () => true }));
vi.mock('@/lib/api', () => ({
  updateInstanceSettings: vi.fn(),
  updateInstanceProjectSettings: vi.fn(),
  useAvailableProjects: () => ({ data: undefined }),
  useInstanceSettings: () => settings(),
  useNotices: () => ({ data: [] }),
}));

import InstanceSettingsPage from '@/pages/configuration/instance-settings';

describe('InstanceSettingsPage', () => {
  it('keeps the form when a reload fails after the settings loaded', () => {
    settings.mockReturnValue({ data: SETTINGS, error: new Error('Offline') });
    render(<InstanceSettingsPage />);
    expect(screen.getByDisplayValue('Hello')).toBeInTheDocument();
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('shows the error when the settings never loaded', () => {
    settings.mockReturnValue({ error: new Error('Offline') });
    render(<InstanceSettingsPage />);
    expect(screen.getByText('Offline')).toBeInTheDocument();
  });
});
