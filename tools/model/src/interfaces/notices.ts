// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A notice shown to users as a banner: for every user, or for the readers
 * of one project. The host gives them; the server only shows them.
 */
export interface Notice {
  text: string;
  /** The project it is about; unset for the whole instance. */
  project?: string;
  /**
   * Who it is from, as the banner labels it, e.g. the host's name or
   * "Administrator"; unset for no label. Notices from the same one share a
   * banner.
   */
  from?: string;
}
