// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import {
  actionCovers,
  applyInstanceSettingsChange,
  DEFAULT_INSTANCE_SETTINGS,
  type InstanceSettings,
  type InstanceSettingsChange,
} from '@cyberismo/model';
import {
  noticesFor,
  readInstanceSettings,
  writeInstanceSettings,
  type InstanceSettingsStore,
} from '../../../src/api/directory/instance-settings.js';
import {
  PERMIT_READ,
  type Permits,
} from '../../../src/api/authorization.js';
import { ActionDeniedError } from '../../../src/shared/exceptions/index.js';

function memoryStore(initial: InstanceSettings = DEFAULT_INSTANCE_SETTINGS) {
  let settings = initial;
  return {
    read: vi.fn(async () => settings),
    write: vi.fn(async (change: InstanceSettingsChange) => {
      settings = applyInstanceSettingsChange(settings, change);
      return settings;
    }),
  } satisfies InstanceSettingsStore;
}

// Everything but the instance settings: an editor of every project's
// configuration.
const ALL_BUT_SETTINGS: Permits = ({ action }) =>
  !actionCovers('settings.write', action);

describe('instance settings', () => {
  it('are read and changed by whoever may take settings.write', async () => {
    const store = memoryStore();
    const permits: Permits = ({ action }) => action === 'settings.write';
    await expect(
      writeInstanceSettings(store, { readOnly: true }, permits),
    ).resolves.toEqual({ readOnly: true, projects: {} });
    await expect(readInstanceSettings(store, permits)).resolves.toEqual({
      readOnly: true,
      projects: {},
    });
  });

  it('are refused to everyone else, configuration writers too', async () => {
    const store = memoryStore();
    for (const permits of [PERMIT_READ, ALL_BUT_SETTINGS]) {
      await expect(readInstanceSettings(store, permits)).rejects.toThrow(
        ActionDeniedError,
      );
      await expect(
        writeInstanceSettings(store, { readOnly: true }, permits),
      ).rejects.toThrow(ActionDeniedError);
    }
    expect(store.read).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
  });
});

describe('noticesFor', () => {
  const store = memoryStore({
    readOnly: false,
    announcement: 'Admin says hi',
    projects: {
      a: { readOnly: true, announcement: 'A is frozen' },
      b: { readOnly: false, announcement: 'B moves' },
    },
  });
  const asked: (string | undefined)[] = [];
  const notices = async (project?: string) => {
    asked.push(project);
    return [
      { text: 'Maintenance tonight' },
      ...(project === 'a' ? [{ text: 'A is moving', project: 'a' }] : []),
    ];
  };
  const sources = { settings: store, notices };

  it("gives the whole instance's notices, with their source", async () => {
    asked.length = 0;
    await expect(noticesFor(sources)).resolves.toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'admin', text: 'Admin says hi' },
    ]);
    expect(asked).toEqual([undefined]);
  });

  it("gives with a project the instance's notices and that project's", async () => {
    asked.length = 0;
    await expect(
      noticesFor(sources, { project: 'a', permits: PERMIT_READ }),
    ).resolves.toEqual([
      { source: 'host', text: 'Maintenance tonight' },
      { source: 'host', text: 'A is moving', project: 'a' },
      { source: 'admin', text: 'Admin says hi' },
      { source: 'admin', text: 'A is frozen', project: 'a' },
    ]);
    expect(asked).toEqual(['a']);
  });

  it('refuses a project the user may not read, asking no source', async () => {
    asked.length = 0;
    store.read.mockClear();
    await expect(
      noticesFor(sources, { project: 'a', permits: () => false }),
    ).rejects.toThrow(ActionDeniedError);
    expect(asked).toEqual([]);
    expect(store.read).not.toHaveBeenCalled();
  });

  it("gives no other project's notices, even when the host does", async () => {
    const given = await noticesFor(
      {
        notices: async () => [{ text: 'all' }, { text: 'of b', project: 'b' }],
      },
      { project: 'a', permits: PERMIT_READ },
    );
    expect(given.map((notice) => notice.text)).toEqual(['all']);
  });

  it('gives none without sources', async () => {
    await expect(noticesFor({})).resolves.toEqual([]);
  });
});
