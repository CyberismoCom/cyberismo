// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Loader } from 'vega';

/**
 * A vega loader that loads nothing, for rendering charts on the server.
 * Vega's default loader reads files and makes network requests; with this
 * one a chart can only use the data written into its spec (`values`).
 *
 * It records the data and image URLs that the spec asked for, so that the
 * macro can report them. Links (`href`) are dropped without a report: they
 * load nothing, and a link in a chart rendered as an image cannot be followed.
 */
export class InlineOnlyLoader implements Loader {
  readonly refused: string[] = [];

  load = async (uri: string) => this.refuse(uri);
  http = async (uri: string) => this.refuse(uri);
  file = async (uri: string) => this.refuse(uri);

  // Resolves instead of rejecting: vega does not catch a rejected link
  // sanitize, and the unhandled rejection would end the process.
  sanitize = async (uri: string, options: { context: string }) => {
    if (options?.context !== 'href') {
      this.refused.push(String(uri));
    }
    return { href: '' };
  };

  private refuse(uri: string): never {
    this.refused.push(String(uri));
    throw new Error(`Not loaded: ${uri}`);
  }
}
