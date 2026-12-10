// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import useSWR, { mutate } from 'swr';
import type {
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

/**
 * Changes the instance settings, and reloads what they change: the
 * notices, and what the user may do in each project.
 */
export async function updateInstanceSettings(
  change: InstanceSettingsChange,
): Promise<InstanceSettings> {
  const settings = await callApi<InstanceSettings>(
    globalApiPaths.settings(),
    'PUT',
    change,
  );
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
