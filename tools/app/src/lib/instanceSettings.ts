// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  InstanceProjectSettings,
  InstanceSettings,
  InstanceSettingsChange,
} from '@cyberismo/model';

/** The settings of the instance, or of one project, as a form edits them. */
export interface SettingsDraft {
  readOnly: boolean;
  announcement: string;
}

/** The settings of the project `prefix`, if it has any set. */
export function projectSettingsOf(
  settings: InstanceSettings,
  prefix: string,
): InstanceProjectSettings | undefined {
  return Object.prototype.hasOwnProperty.call(settings.projects, prefix)
    ? settings.projects[prefix]
    : undefined;
}

/** The draft of `settings`, the defaults when there are none. */
export const draftOf = (settings?: {
  readOnly: boolean;
  announcement?: string;
}): SettingsDraft => ({
  readOnly: settings?.readOnly ?? false,
  announcement: settings?.announcement ?? '',
});

const sameDraft = (a: SettingsDraft, b: SettingsDraft) =>
  a.readOnly === b.readOnly && a.announcement.trim() === b.announcement.trim();

const changeOf = (draft: SettingsDraft) => ({
  readOnly: draft.readOnly,
  announcement: draft.announcement.trim() || null,
});

/**
 * The change that makes `settings` what the drafts say: only the instance,
 * or the projects, whose drafts differ from them.
 * @param instance The instance's draft; unset when it was not edited.
 */
export function settingsChange(
  settings: InstanceSettings,
  instance: SettingsDraft | undefined,
  projects: Record<string, SettingsDraft>,
): InstanceSettingsChange {
  const change: InstanceSettingsChange = {};
  if (instance && !sameDraft(instance, draftOf(settings))) {
    Object.assign(change, changeOf(instance));
  }
  for (const [prefix, draft] of Object.entries(projects)) {
    if (!sameDraft(draft, draftOf(projectSettingsOf(settings, prefix)))) {
      change.projects = { ...change.projects, [prefix]: changeOf(draft) };
    }
  }
  return change;
}
