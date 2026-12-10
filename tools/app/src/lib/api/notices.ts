// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import useSWR from 'swr';
import type { Notice } from '@cyberismo/model';
import { globalApiPaths } from '../swr';
import { getConfig } from '../utils';

// Notices change seldom and nothing pushes them, so they are reloaded on
// this interval, and when the window gets focus again.
export const NOTICES_REFRESH_MS = 60_000;

/**
 * The notices of the whole instance, and with `project` also that
 * project's. None where the server gives none.
 */
export const useNotices = (project?: string) => {
  const { staticMode, features } = getConfig();
  return useSWR<Notice[]>(
    !staticMode && features?.notices ? globalApiPaths.notices(project) : null,
    { refreshInterval: NOTICES_REFRESH_MS },
  );
};
