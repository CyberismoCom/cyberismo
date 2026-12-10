// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import useSWR, { mutate } from 'swr';
import type {
  InstanceProjectSettingsChange,
  InstanceSettings,
  InstanceSettingsChange,
} from '@cyberismo/model';
import { callApi, globalApiPaths } from '../swr';

/**
 * The instance settings.
 * @param enabled Whether to load them: only for a user who may change them.
 */
export const useInstanceSettings = (enabled: boolean) =>
  useSWR<InstanceSettings>(enabled ? globalApiPaths.settings() : null);

// What a change to the settings changes: the notices, and what the user
// may do in each project.
async function reloadAfter(settings: InstanceSettings) {
  await Promise.all([
    mutate(globalApiPaths.settings(), settings, { revalidate: false }),
    // The instance's notices, and every project's.
    mutate(
      (key) =>
        typeof key === 'string' &&
        (key === globalApiPaths.notices() ||
          /^\/api\/projects\/[^/]+\/notices$/.test(key)),
    ),
    mutate(globalApiPaths.projects()),
  ]);
  return settings;
}

/** Changes the instance's own settings, and reloads what they change. */
export async function updateInstanceSettings(
  change: InstanceSettingsChange,
): Promise<InstanceSettings> {
  return reloadAfter(
    await callApi<InstanceSettings>(globalApiPaths.settings(), 'PUT', change),
  );
}

/** Changes the settings of a project, and reloads what they change. */
export async function updateInstanceProjectSettings(
  prefix: string,
  change: InstanceProjectSettingsChange,
): Promise<InstanceSettings> {
  return reloadAfter(
    await callApi<InstanceSettings>(
      globalApiPaths.projectSettings(prefix),
      'PUT',
      change,
    ),
  );
}
