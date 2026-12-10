// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type {
  InstanceProjectSettings,
  InstanceProjectSettingsChange,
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

/** The fields of a form the user changed; the others follow the settings. */
export type SettingsEdits = Partial<SettingsDraft>;

/** `edits` with the fields that `next` changed from `shown`. */
export function withEdits(
  edits: SettingsEdits | undefined,
  shown: SettingsDraft,
  next: SettingsDraft,
): SettingsEdits {
  return {
    ...edits,
    ...(next.readOnly !== shown.readOnly && { readOnly: next.readOnly }),
    ...(next.announcement !== shown.announcement && {
      announcement: next.announcement,
    }),
  };
}

/** What a form shows: the settings, with the user's edits over them. */
export const shownDraft = (
  current: SettingsDraft,
  edits: SettingsEdits | undefined,
): SettingsDraft => ({ ...current, ...edits });

// The edited fields that differ from the settings, and only those, so that
// a save does not undo what another admin changed in the others meanwhile.
const changeOf = (
  edits: SettingsEdits | undefined,
  current: SettingsDraft,
): InstanceSettingsChange & InstanceProjectSettingsChange => ({
  ...(edits?.readOnly !== undefined &&
    edits.readOnly !== current.readOnly && { readOnly: edits.readOnly }),
  ...(edits?.announcement !== undefined &&
    edits.announcement.trim() !== current.announcement.trim() && {
      announcement: edits.announcement.trim() || null,
    }),
});

/** The change the instance's edits make to its own settings; empty for none. */
export const instanceChange = (
  settings: InstanceSettings,
  edits: SettingsEdits | undefined,
): InstanceSettingsChange => changeOf(edits, draftOf(settings));

/** The change the edits of the project `prefix` make; empty for none. */
export const projectChange = (
  settings: InstanceSettings,
  prefix: string,
  edits: SettingsEdits | undefined,
): InstanceProjectSettingsChange =>
  changeOf(edits, draftOf(projectSettingsOf(settings, prefix)));

/** Whether a change changes anything. */
export const changesAnything = (change: object): boolean =>
  Object.keys(change).length > 0;
