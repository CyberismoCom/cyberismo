// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  applyInstanceSettingsChange,
  applyProjectSettingsChange,
  DEFAULT_INSTANCE_SETTINGS,
  type InstanceSettings,
} from '../src/interfaces/instance-settings.js';

const SETTINGS: InstanceSettings = {
  readOnly: false,
  announcement: 'Hello',
  projects: {
    a: { readOnly: true, announcement: 'Frozen' },
    b: { readOnly: false, announcement: 'B' },
  },
};

describe('applyInstanceSettingsChange', () => {
  it('leaves unset fields as they are', () => {
    expect(applyInstanceSettingsChange(SETTINGS, {})).toEqual(SETTINGS);
  });

  it("changes the instance's fields, and no project's", () => {
    expect(
      applyInstanceSettingsChange(SETTINGS, {
        readOnly: true,
        announcement: ' Maintenance ',
      }),
    ).toEqual({ ...SETTINGS, readOnly: true, announcement: 'Maintenance' });
  });

  it('removes an announcement set to null or to nothing', () => {
    for (const announcement of [null, '', '  ']) {
      const next = applyInstanceSettingsChange(SETTINGS, { announcement });
      expect(next).not.toHaveProperty('announcement');
    }
  });

  it('does not change the settings it is given', () => {
    const before = structuredClone(SETTINGS);
    applyInstanceSettingsChange(SETTINGS, { readOnly: true });
    applyProjectSettingsChange(SETTINGS, 'a', null);
    applyProjectSettingsChange(SETTINGS, 'c', { readOnly: true });
    expect(SETTINGS).toEqual(before);
  });
});

describe('applyProjectSettingsChange', () => {
  it('changes only the fields given, of that project only', () => {
    const next = applyProjectSettingsChange(SETTINGS, 'a', { readOnly: false });
    expect(next).toEqual({
      ...SETTINGS,
      projects: {
        ...SETTINGS.projects,
        a: { readOnly: false, announcement: 'Frozen' },
      },
    });
  });

  it('adds a project, and drops one reset or left with the defaults', () => {
    expect(
      applyProjectSettingsChange(SETTINGS, 'c', { readOnly: true }).projects.c,
    ).toEqual({ readOnly: true });
    expect(applyProjectSettingsChange(SETTINGS, 'a', null).projects).toEqual({
      b: SETTINGS.projects.b,
    });
    expect(
      applyProjectSettingsChange(SETTINGS, 'b', { announcement: null })
        .projects,
    ).toEqual({ a: SETTINGS.projects.a });
  });

  it('takes any prefix as a project of its own', () => {
    const next = applyProjectSettingsChange(
      DEFAULT_INSTANCE_SETTINGS,
      '__proto__',
      { readOnly: true },
    );
    expect(Object.getPrototypeOf(next.projects)).toBe(Object.prototype);
    expect(Object.hasOwn(next.projects, '__proto__')).toBe(true);
    expect(DEFAULT_INSTANCE_SETTINGS.projects).toEqual({});
  });
});
