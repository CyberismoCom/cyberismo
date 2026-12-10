// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  HostNotice,
  InstanceSettings,
  InstanceSettingsChange,
  Notice,
} from '@cyberismo/model';
import { demand, type Permits } from '../authorization.js';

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

/**
 * The host's own notices: those of the whole instance, and with `project`
 * also that project's. Only those: nothing of another project.
 */
export type HostNoticeProvider = (project?: string) => Promise<HostNotice[]>;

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

/** The project whose notices are asked for, with the user's permits there. */
export interface NoticeScope {
  project: string;
  /** The host's policy for the user in the project; needs 'project.read'. */
  permits: Permits;
}

/**
 * The notices of the host and of the administrators: the whole instance's,
 * which every authenticated user sees, and with `scope` also the project's.
 * @throws ActionDeniedError if `scope.permits` do not let the user read the
 *   project.
 */
export async function noticesFor(
  sources: NoticeSources,
  scope?: NoticeScope,
): Promise<Notice[]> {
  const project = scope?.project;
  if (scope) demand(scope.permits, { action: 'project.read' });
  const [hostNotices, settings] = await Promise.all([
    sources.notices?.(project) ?? [],
    sources.settings?.read(),
  ]);
  const notices: Notice[] = hostNotices
    // A host that gave more than it was asked for still shows only these.
    .filter(
      (notice) => notice.project === undefined || notice.project === project,
    )
    .map(({ text, project }) =>
      project === undefined
        ? { source: 'host', text }
        : { source: 'host', text, project },
    );
  if (settings?.announcement) {
    notices.push({ source: 'admin', text: settings.announcement });
  }
  const ofProject =
    project !== undefined &&
    settings &&
    Object.hasOwn(settings.projects, project)
      ? settings.projects[project].announcement
      : undefined;
  if (ofProject) {
    notices.push({ source: 'admin', text: ofProject, project });
  }
  return notices;
}
