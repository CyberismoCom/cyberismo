// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The freeze of the instance settings: the projects, or the whole instance,
 * that the instance's administrators made read-only.
 *
 * Permits answer at once, and the store answers later, so the freeze is
 * read from the settings last seen. They are read again after every change
 * made through this server, and on a check once they are older than
 * MAX_AGE_MS, so a change made elsewhere applies within about that time.
 * Until the first read nothing is frozen, and while the store fails the
 * settings last seen stay: a freeze arriving late beats an outage.
 */

import {
  DEFAULT_INSTANCE_SETTINGS,
  type InstanceSettings,
} from '@cyberismo/model';
import type { InstanceSettingsStore } from '@cyberismo/data-handler';
import type { Freeze } from './auth/policy.js';

export const MAX_AGE_MS = 10_000;

/** The instance settings last seen, and the freeze they make. */
export class InstanceSettingsFreeze implements Freeze {
  private settings: InstanceSettings = DEFAULT_INSTANCE_SETTINGS;
  private readAt = -Infinity;
  private reading: Promise<void> | undefined;
  private lastFailure: string | undefined;

  constructor(private readonly store: InstanceSettingsStore) {}

  instance(): boolean {
    return this.current().readOnly;
  }

  project(prefix: string): boolean {
    const settings = this.current();
    return (
      settings.readOnly ||
      (Object.hasOwn(settings.projects, prefix) &&
        settings.projects[prefix].readOnly)
    );
  }

  /** Takes `settings` as the settings now, e.g. after a change. */
  seen(settings: InstanceSettings): void {
    this.settings = settings;
    this.readAt = Date.now();
  }

  /** Reads the settings from the store; one read at a time. */
  refresh(): Promise<void> {
    this.reading ??= this.store
      .read()
      .then(
        (settings) => {
          this.seen(settings);
          this.lastFailure = undefined;
        },
        (error: unknown) => {
          // Tried again once the settings are older than MAX_AGE_MS again.
          this.readAt = Date.now();
          const reason = error instanceof Error ? error.message : String(error);
          if (reason !== this.lastFailure) {
            this.lastFailure = reason;
            console.error(
              `instance settings: ${reason}, keeping the settings last seen`,
            );
          }
        },
      )
      .finally(() => {
        this.reading = undefined;
      });
    return this.reading;
  }

  private current(): InstanceSettings {
    if (Date.now() - this.readAt > MAX_AGE_MS) {
      void this.refresh();
    }
    return this.settings;
  }
}
