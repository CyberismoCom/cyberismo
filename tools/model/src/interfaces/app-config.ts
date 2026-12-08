// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The optional parts of the server that the app may offer. */
export interface AppFeatures {
  /**
   * The server keeps instance settings (`/api/settings`): the host gave it
   * a store for them.
   */
  settings: boolean;
  /**
   * The server gives notices (`/api/notices`): the host gave it a source of
   * notices, or a store of instance settings.
   */
  notices: boolean;
}

/** The app's configuration, from `/api/config`. */
export interface AppConfig {
  /** A static site: everything may only be read. */
  staticMode: boolean;
  logoutUrl?: string;
  defaultProject?: string;
  extensionUrl?: string;
  /** Unset where none is offered, as on a static site. */
  features?: AppFeatures;
}
