// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import {
  applyInstanceSettingsChange,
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

  it('does not change the settings it is given', () => {
    const before = structuredClone(SETTINGS);
    applyInstanceSettingsChange(SETTINGS, {
      readOnly: true,
      projects: { a: null, c: { readOnly: true } },
    });
    expect(SETTINGS).toEqual(before);
  });

  it('changes the instance fields', () => {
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

  it('changes only the fields given of a project', () => {
    const next = applyInstanceSettingsChange(SETTINGS, {
      projects: { a: { readOnly: false } },
    });
    expect(next.projects.a).toEqual({
      readOnly: false,
      announcement: 'Frozen',
    });
    expect(next.projects.b).toEqual(SETTINGS.projects.b);
  });

  it('adds a project, and drops one reset or left with the defaults', () => {
    const next = applyInstanceSettingsChange(SETTINGS, {
      projects: {
        a: null,
        b: { announcement: null },
        c: { readOnly: true },
      },
    });
    expect(next.projects).toEqual({ c: { readOnly: true } });
  });

  it('takes any prefix as a project of its own', () => {
    const next = applyInstanceSettingsChange(
      DEFAULT_INSTANCE_SETTINGS,
      JSON.parse('{"projects": {"__proto__": {"readOnly": true}}}'),
    );
    expect(Object.getPrototypeOf(next.projects)).toBe(Object.prototype);
    expect(Object.hasOwn(next.projects, '__proto__')).toBe(true);
    expect(DEFAULT_INSTANCE_SETTINGS.projects).toEqual({});
  });
});
