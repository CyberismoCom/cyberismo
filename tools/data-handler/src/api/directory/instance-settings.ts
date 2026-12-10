// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  HostNotice,
  InstanceSettings,
  InstanceSettingsChange,
  Notice,
} from '@cyberismo/model';
import { allows, demand, type Permits } from '../authorization.js';

/**
 * Where a host keeps the settings of its instance (see InstanceSettings in
 * `@cyberismo/model`). data-handler has no store of its own: a standalone
 * server has no instance settings.
 */
export interface InstanceSettingsStore {
  /** The settings as they are now. */
  read(): Promise<InstanceSettings>;
  /**
   * Applies `change` as one change, as `applyInstanceSettingsChange` of
   * `@cyberismo/model` does.
   * @returns the settings after the change.
   */
  write(change: InstanceSettingsChange): Promise<InstanceSettings>;
}

/** The host's own notices, for every user or for a project's readers. */
export type HostNoticeProvider = () => Promise<HostNotice[]>;

/**
 * The instance settings, for those who may change them.
 * @param permits The host's policy for the caller outside any one project;
 *   needs 'settings.write'.
 * @throws ActionDeniedError if `permits` do not allow it.
 */
export async function readInstanceSettings(
  store: InstanceSettingsStore,
  permits: Permits,
): Promise<InstanceSettings> {
  demand(permits, { action: 'settings.write' });
  return store.read();
}

/**
 * Changes the instance settings.
 * @param permits The host's policy for the caller outside any one project;
 *   needs 'settings.write'.
 * @returns the settings after the change.
 * @throws ActionDeniedError if `permits` do not allow it.
 */
export async function writeInstanceSettings(
  store: InstanceSettingsStore,
  change: InstanceSettingsChange,
  permits: Permits,
): Promise<InstanceSettings> {
  demand(permits, { action: 'settings.write' });
  return store.write(change);
}

/** Where notices come from; either may be missing. */
export interface NoticeSources {
  /** Its announcements are the administrators' notices. */
  settings?: InstanceSettingsStore;
  notices?: HostNoticeProvider;
}

/**
 * The notices a user sees: the host's and the administrators', those for
 * the whole instance and those of the projects the user may read. Any
 * authenticated user sees the instance's.
 * @param permitsFor The host's policy for the user per project; only the
 *   notices of the projects it lets the user read ('project.read') are
 *   given.
 * @param project Only the notices of this project, with the instance's.
 */
export async function noticesFor(
  sources: NoticeSources,
  permitsFor: (prefix: string) => Permits,
  project?: string,
): Promise<Notice[]> {
  const [hostNotices, settings] = await Promise.all([
    sources.notices?.() ?? [],
    sources.settings?.read(),
  ]);
  const notices: Notice[] = hostNotices.map(({ text, project }) =>
    project === undefined
      ? { source: 'host', text }
      : { source: 'host', text, project },
  );
  if (settings?.announcement) {
    notices.push({ source: 'admin', text: settings.announcement });
  }
  for (const [prefix, { announcement }] of Object.entries(
    settings?.projects ?? {},
  )) {
    if (announcement) {
      notices.push({ source: 'admin', text: announcement, project: prefix });
    }
  }
  return notices.filter(
    (notice) =>
      notice.project === undefined ||
      ((project === undefined || notice.project === project) &&
        allows(permitsFor(notice.project), { action: 'project.read' })),
  );
}
