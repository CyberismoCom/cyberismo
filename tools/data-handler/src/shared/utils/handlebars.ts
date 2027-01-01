// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { format } from 'node:util';
import Handlebars from 'handlebars';

/**
 * A new Handlebars environment whose `{{log}}` helper writes its arguments to
 * standard error, formatted as console.log would, whatever the level. Every
 * template Cyberismo compiles uses one.
 */
export function createHandlebars(): typeof Handlebars {
  const handlebars = Handlebars.create();
  handlebars.log = (_level: unknown, ...message: unknown[]) => {
    // Report authors debug templates with {{log}}: it shows in the terminal
    // that runs Cyberismo, not in the log file. The one sanctioned write to
    // stderr in library code.
    process.stderr.write(format(...message) + '\n');
  };
  return handlebars;
}
