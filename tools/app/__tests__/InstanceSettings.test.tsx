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
const dispatch = vi.fn();
vi.mock('react-redux', () => ({ useDispatch: () => dispatch }));
vi.mock('@/lib/api', () => ({
  useAvailableProjects: () => projects(),
}));
vi.mock('@/lib/utils', () => ({ getConfig: () => config() }));

import { useCanManageInstanceSettings } from '@/lib/auth/useCan';
import InstanceSettingsEditor from '@/components/instance-settings/InstanceSettingsEditor';
import {
  instanceChange,
  projectChange,
  withEdits,
} from '@/lib/instanceSettings';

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
});

const SETTINGS: InstanceSettings = {
  readOnly: false,
  announcement: 'Hello',
  projects: { a: { readOnly: true } },
};

describe('instanceChange and projectChange', () => {
  it('are empty when nothing was edited, or edited back', () => {
    expect(instanceChange(SETTINGS, undefined)).toEqual({});
    expect(instanceChange(SETTINGS, { announcement: ' Hello ' })).toEqual({});
    expect(
      projectChange(SETTINGS, 'a', { readOnly: true, announcement: '' }),
    ).toEqual({});
  });

  it('give what differs, an emptied announcement as null', () => {
    expect(
      instanceChange(SETTINGS, { readOnly: false, announcement: '' }),
    ).toEqual({ announcement: null });
    expect(projectChange(SETTINGS, 'a', { readOnly: false })).toEqual({
      readOnly: false,
    });
    expect(projectChange(SETTINGS, 'b', { announcement: 'New' })).toEqual({
      announcement: 'New',
    });
  });

  it('leave out the fields not edited, which another admin may have changed', () => {
    // Since the form opened, someone else changed the announcement.
    const changed = { ...SETTINGS, announcement: 'Changed meanwhile' };
    expect(instanceChange(changed, { readOnly: true })).toEqual({
      readOnly: true,
    });
  });
});

describe('withEdits', () => {
  it('keeps only the fields the user changed', () => {
    const shown = { readOnly: false, announcement: 'Hello' };
    expect(withEdits(undefined, shown, { ...shown, readOnly: true })).toEqual({
      readOnly: true,
    });
    expect(
      withEdits({ readOnly: true }, shown, { ...shown, announcement: 'Bye' }),
    ).toEqual({ readOnly: true, announcement: 'Bye' });
  });
});

describe('InstanceSettingsEditor', () => {
  it("shows the host's notices, and saves only what was changed", async () => {
    const onSaveInstance = vi.fn(async () => SETTINGS);
    const onSaveProject = vi.fn(async () => SETTINGS);
    render(
      <InstanceSettingsEditor
        settings={SETTINGS}
        projects={[{ prefix: 'a', name: 'A' }]}
        hostNotices={[{ source: 'host', text: 'Maintenance' }]}
        onSaveInstance={onSaveInstance}
        onSaveProject={onSaveProject}
      />,
    );
    const notes = screen.getAllByText(/instanceSettings.hostNotice/);
    expect(notes.map((note) => note.textContent)).toEqual([
      'instanceSettings.hostNotice: Maintenance',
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
      expect(onSaveProject).toHaveBeenCalledWith('a', { readOnly: false }),
    );
    expect(onSaveInstance).not.toHaveBeenCalled();
  });

  it('saves each scope on its own, and keeps one that fails edited', async () => {
    const onSaveInstance = vi.fn(async () => SETTINGS);
    const onSaveProject = vi.fn(async () => {
      throw new Error('Project refused');
    });
    dispatch.mockClear();
    render(
      <InstanceSettingsEditor
        settings={SETTINGS}
        projects={[{ prefix: 'a', name: 'A' }]}
        hostNotices={[]}
        onSaveInstance={onSaveInstance}
        onSaveProject={onSaveProject}
      />,
    );
    const switches = screen.getAllByRole('switch');
    fireEvent.click(switches[0]);
    fireEvent.click(switches[1]);
    fireEvent.click(screen.getByRole('button', { name: 'save' }));
    await waitFor(() =>
      expect(onSaveInstance).toHaveBeenCalledWith({ readOnly: true }),
    );
    await waitFor(() =>
      expect(
        dispatch.mock.calls.some(
          ([action]) =>
            (action as { payload?: { message?: string } }).payload?.message ===
            'Project refused',
        ),
      ).toBe(true),
    );
    // The instance's change was saved; the project's is still there.
    const after = screen.getAllByRole('switch') as HTMLInputElement[];
    expect(after[1].checked).toBe(false);
    expect(screen.getByRole('button', { name: 'save' })).toBeEnabled();
  });

  it('marks the page edited while a change is unsaved, and not once gone', () => {
    dispatch.mockClear();
    const { unmount } = render(
      <InstanceSettingsEditor
        settings={SETTINGS}
        projects={[]}
        hostNotices={[]}
        onSaveInstance={vi.fn(async () => SETTINGS)}
        onSaveProject={vi.fn(async () => SETTINGS)}
      />,
    );
    const edited = () =>
      dispatch.mock.calls.map(
        ([action]) => (action as { payload: boolean }).payload,
      );
    expect(edited()).toEqual([false]);
    fireEvent.click(screen.getAllByRole('switch')[0]);
    expect(edited().at(-1)).toBe(true);
    unmount();
    expect(edited().at(-1)).toBe(false);
  });
});
