// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The door of this domain: api/ imports it only through here. */

export {
  notExportedWarning,
  rewriteAsciidocCardXrefs,
} from './asciidoc-xref.js';
export { evaluateContentMacros, macroErrorText } from './content.js';
export { evaluateMacros, macroCount } from './registry.js';
export { RenderParts } from './parts.js';
export { default as ReportMacro } from './report/index.js';
export { default as TaskQueue, userRendersDone } from './task-queue.js';
