// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Settings of a server instance as a whole, which its administrators set:
// whether the instance, or one of its projects, is read-only, and what
// announcement its users see. A standalone server has none; a host that
// keeps them gives the server a store for them.

/** The settings of one project of an instance. */
export interface InstanceProjectSettings {
  /** Only those who may change the instance settings change the project. */
  readOnly: boolean;
  /** Shown to everyone who may read the project. */
  announcement?: string;
}

/** The settings of an instance. */
export interface InstanceSettings {
  /** Every project is read-only, and no project may be created. */
  readOnly: boolean;
  /** Shown to every user. */
  announcement?: string;
  /** Per project, by prefix. A project not here has the defaults. */
  projects: Record<string, InstanceProjectSettings>;
}

/** A change to the settings of one project; unset fields stay as they are. */
export interface InstanceProjectSettingsChange {
  readOnly?: boolean;
  /** The new announcement; null or an empty one removes it. */
  announcement?: string | null;
}

/**
 * A change to the instance's own settings, not its projects'; unset fields
 * stay as they are.
 */
export interface InstanceSettingsChange {
  readOnly?: boolean;
  /** The new announcement; null or an empty one removes it. */
  announcement?: string | null;
}

/** The settings of an instance that has none set. */
export const DEFAULT_INSTANCE_SETTINGS: InstanceSettings = Object.freeze({
  readOnly: false,
  projects: Object.freeze({}) as Record<string, InstanceProjectSettings>,
});

// The announcement `change` leaves, from the `current` one.
function announcementAfter(
  current: string | undefined,
  change: string | null | undefined,
): string | undefined {
  if (change === undefined) return current;
  const text = change?.trim();
  return text ? text : undefined;
}

// `current` after `change`: the read-only switch, and an announcement only
// where one is left.
function scopeAfter(
  current: { readOnly: boolean; announcement?: string },
  change: InstanceSettingsChange,
): { readOnly: boolean; announcement?: string } {
  const next: { readOnly: boolean; announcement?: string } = {
    readOnly: change.readOnly ?? current.readOnly,
  };
  const announcement = announcementAfter(
    current.announcement,
    change.announcement,
  );
  if (announcement) next.announcement = announcement;
  return next;
}

/**
 * The settings after `change` to the instance's own; a new object, and
 * `settings` is left as it is.
 */
export function applyInstanceSettingsChange(
  settings: InstanceSettings,
  change: InstanceSettingsChange,
): InstanceSettings {
  return { ...scopeAfter(settings, change), projects: settings.projects };
}

/**
 * The settings after `change` to the project `prefix`, or after resetting
 * it to the defaults when `change` is null; a new object, and `settings` is
 * left as it is. A project left with the defaults is dropped, so the
 * settings list only the projects that have some set.
 */
export function applyProjectSettingsChange(
  settings: InstanceSettings,
  prefix: string,
  change: InstanceProjectSettingsChange | null,
): InstanceSettings {
  // A Map, and Object.fromEntries, so that a prefix such as '__proto__'
  // is a key like any other.
  const projects = new Map(Object.entries(settings.projects));
  const next = change
    ? scopeAfter(projects.get(prefix) ?? { readOnly: false }, change)
    : undefined;
  if (next && (next.readOnly || next.announcement)) {
    projects.set(prefix, next);
  } else {
    projects.delete(prefix);
  }
  const after: InstanceSettings = {
    readOnly: settings.readOnly,
    projects: Object.fromEntries(projects),
  };
  if (settings.announcement) after.announcement = settings.announcement;
  return after;
}

/** Who a notice is from. */
export type NoticeSource =
  /** The hosting environment, e.g. planned maintenance. */
  | 'host'
  /** An administrator of the instance: an announcement of its settings. */
  | 'admin';

/** A notice from the host, for every user or for a project's readers. */
export interface HostNotice {
  text: string;
  /** The project it is about; unset for the whole instance. */
  project?: string;
}

/** A notice shown to users, with where it is from. */
export interface Notice extends HostNotice {
  source: NoticeSource;
}
