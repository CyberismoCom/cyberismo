// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  AppConfig,
  InstanceSettings,
  ProjectList,
} from '@cyberismo/model';

const projects = vi.fn(() => ({ data: undefined as ProjectList | undefined }));
const config = vi.fn((): AppConfig => ({ staticMode: false }));

vi.mock('react-router', () => ({ useParams: () => ({}) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (s: string, options?: { text?: string }) =>
      options?.text ? `${s}: ${options.text}` : s,
  }),
}));
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }));
vi.mock('@/lib/api', () => ({
  useAvailableProjects: () => projects(),
}));
vi.mock('@/lib/utils', () => ({ getConfig: () => config() }));

import { useCanManageInstanceSettings } from '@/lib/auth/useCan';
import InstanceSettingsEditor from '@/components/instance-settings/InstanceSettingsEditor';
import { settingsChange } from '@/lib/instanceSettings';

const listWith = (actions: ProjectList['actions']): ProjectList => ({
  projects: [],
  actions,
  multiProject: false,
});

function Probe() {
  return <span>{String(useCanManageInstanceSettings())}</span>;
}

describe('useCanManageInstanceSettings', () => {
  beforeEach(() => {
    projects.mockReset();
    config.mockReset();
  });

  it.each([
    [true, ['settings.write'], true],
    [false, ['settings.write'], false],
    [true, [], false],
    [true, ['projects.create'], false],
  ] as const)(
    'with the feature %s and the actions %j is %s',
    (settings, actions, expected) => {
      config.mockReturnValue({
        staticMode: false,
        features: { settings, notices: settings },
      });
      projects.mockReturnValue({ data: listWith([...actions]) });
      render(<Probe />);
      expect(screen.getByText(String(expected))).toBeInTheDocument();
    },
  );

  it('is false on a static site', () => {
    config.mockReturnValue({
      staticMode: true,
      features: { settings: true, notices: true },
    });
    projects.mockReturnValue({ data: listWith(['settings.write']) });
    render(<Probe />);
    expect(screen.getByText('false')).toBeInTheDocument();
  });
});

const SETTINGS: InstanceSettings = {
  readOnly: false,
  announcement: 'Hello',
  projects: { a: { readOnly: true } },
};

describe('settingsChange', () => {
  const same = { readOnly: false, announcement: 'Hello' };

  it('is empty when nothing was edited, or edited back', () => {
    expect(settingsChange(SETTINGS, undefined, {})).toEqual({});
    expect(
      settingsChange(
        SETTINGS,
        { ...same, announcement: ' Hello ' },
        {
          a: { readOnly: true, announcement: '' },
        },
      ),
    ).toEqual({});
  });

  it('gives what differs, an emptied announcement as null', () => {
    expect(
      settingsChange(
        SETTINGS,
        { readOnly: false, announcement: '' },
        {
          a: { readOnly: false, announcement: '' },
          b: { readOnly: false, announcement: 'New' },
        },
      ),
    ).toEqual({
      readOnly: false,
      announcement: null,
      projects: {
        a: { readOnly: false, announcement: null },
        b: { readOnly: false, announcement: 'New' },
      },
    });
  });
});

describe('InstanceSettingsEditor', () => {
  it("shows the host's notices, and saves only what was changed", async () => {
    const onSave = vi.fn(async () => SETTINGS);
    render(
      <InstanceSettingsEditor
        settings={SETTINGS}
        projects={[{ prefix: 'a', name: 'A' }]}
        hostNotices={[
          { source: 'host', text: 'Maintenance' },
          { source: 'host', text: 'A moves', project: 'a' },
        ]}
        onSave={onSave}
      />,
    );
    const notes = screen.getAllByText(/instanceSettings.hostNotice/);
    expect(notes.map((note) => note.textContent)).toEqual([
      'instanceSettings.hostNotice: Maintenance',
      'instanceSettings.hostNotice: A moves',
    ]);
    // Notes, not fields.
    expect(screen.queryByDisplayValue('Maintenance')).toBeNull();

    const save = screen.getByRole('button', { name: 'save' });
    expect(save).toBeDisabled();
    const switches = screen.getAllByRole('switch');
    expect(switches.map((s) => (s as HTMLInputElement).checked)).toEqual([
      false,
      true,
    ]);
    fireEvent.click(switches[1]);
    fireEvent.click(save);
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        projects: { a: { readOnly: false, announcement: null } },
      }),
    );
  });
});
