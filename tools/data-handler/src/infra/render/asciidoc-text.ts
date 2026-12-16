// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { convert } from '@asciidoctor/core';
import { decodeHTML } from 'entities';

// Handlebars tags, which raw blocks show as they are: {{x}}, {{#each x}}, {{{x}}}.
const HANDLEBARS = /\{\{\{?[^{}]*\}?\}\}/g;
// Whitespace between tags is layout of the HTML, not text.
const BETWEEN_TAGS = />\s+</g;
// A table cell's paragraph does not end the row's line.
const CELL_PARAGRAPH_END = /<\/p>(\s*<\/t[dh]>)/gi;
// Elements whose content a reader never sees as text.
const DROPPED =
  /<(script|style|svg|math|template)\b[\s\S]*?<\/\1\s*>|<img\b[^>]*>/gi;
// Tags that end a line of text.
const LINE_BREAKS =
  /<\/(p|div|li|dt|dd|tr|h[1-6]|pre|blockquote|caption|table|thead|tbody|ul|ol|dl)\s*>|<br\s*\/?>/gi;
// Tags that separate words within a line (table cells).
const CELL_BREAKS = /<\/(td|th)\s*>/gi;
const TAGS = /<[^>]*>/g;

/**
 * Plain text of what a reader of `asciidoc` sees: AsciiDoc to HTML, then
 * the tags dropped, entities decoded and Handlebars tags (which raw blocks
 * show) dropped. Images, diagrams and scripts are left out; each block and
 * table row is a line of its own.
 */
export async function asciidocToText(asciidoc: string): Promise<string> {
  if (!asciidoc.trim()) {
    return '';
  }
  const html = (
    await convert(asciidoc, {
      safe: 'secure',
      // Keeps a document title (`= Title`) in the text.
      attributes: { showtitle: true },
    })
  ).toString();
  const text = html
    .replace(BETWEEN_TAGS, '> <')
    .replace(DROPPED, ' ')
    .replace(CELL_PARAGRAPH_END, '$1')
    .replace(LINE_BREAKS, '\n')
    .replace(CELL_BREAKS, ' ')
    .replace(TAGS, '');
  return (
    decodeHTML(text)
      .replace(HANDLEBARS, '')
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      // A line with no letter or digit is markup left over, such as the
      // pipe of a table row shown as a listing.
      .filter((line) => /[\p{L}\p{N}]/u.test(line))
      .join('\n')
  );
}
