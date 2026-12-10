// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Notice } from '@cyberismo/model';
import { demand, type Permits } from '../authorization.js';

/**
 * Where a host's notices come from: asked for the whole instance's, or with
 * `project` also that project's, so that a host can answer with one query.
 */
export type NoticeProvider = (project?: string) => Promise<Notice[]>;

/**
 * The notices of the whole instance, and with `project` also that
 * project's.
 * @param permits The host's policy for the caller: outside any one project
 *   for the instance's notices, and in `project` for a project's. Needs
 *   'project.read', the right to read anything.
 * @throws ActionDeniedError if `permits` do not allow it.
 */
export async function noticesFor(
  provider: NoticeProvider,
  permits: Permits,
  project?: string,
): Promise<Notice[]> {
  demand(permits, { action: 'project.read' });
  // A host that gave more than it was asked for still shows only these.
  return (await provider(project)).filter(
    (notice) => notice.project === undefined || notice.project === project,
  );
}
