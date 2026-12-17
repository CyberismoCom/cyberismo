// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { convert } from '@asciidoctor/core';
import { decodeHTML } from 'entities';

// Handlebars tags, which raw blocks show as they are: {{x}}, {{#each x}}, {{{x}}}.
const HANDLEBARS = /\{\{\{?[^{}]*\}?\}\}/g;
// Whitespace between tags is layout of the HTML, not text.
const BETWEEN_TAGS = />\s+</g;
// A table cell, whose blocks stay on the row's line.
const CELL = /<(td|th)\b[\s\S]*?<\/\1\s*>/gi;
// Elements whose content a reader never sees as text.
const DROPPED =
  /<(script|style|svg|math|template|video|audio)\b[\s\S]*?<\/\1\s*>|<img\b[^>]*>/gi;
// Tags that end a line of text.
const LINE_BREAKS =
  /<\/(p|div|li|dt|dd|tr|h[1-6]|pre|blockquote|caption|table|thead|tbody|ul|ol|dl)\s*>|<br\s*\/?>/gi;
// Tags that separate words within a line (table cells).
const CELL_BREAKS = /<\/(td|th)\s*>/gi;
// A tag; a quoted attribute value may hold a >.
const TAGS = /<(?:[^>"']|"[^"]*"|'[^']*')*>/g;

/**
 * Plain text of what a reader of `asciidoc` sees: AsciiDoc to HTML, then
 * the tags and Handlebars tags (which raw blocks show) dropped and entities
 * decoded. Images, diagrams and scripts are left out; each block and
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
  const lines = untilStable(html.replace(BETWEEN_TAGS, '> <'), DROPPED, ' ')
    .replace(CELL, (cell) => cell.replace(LINE_BREAKS, ' '))
    .replace(LINE_BREAKS, '\n')
    .replace(CELL_BREAKS, ' ');
  const text = untilStable(lines, TAGS, '')
    // A < left over is part of a broken tag: text's own < is still &lt; here.
    .replace(/</g, '')
    // Before decoding: an encoded {{ is text written on the page.
    .replace(HANDLEBARS, '');
  return (
    decodeHTML(text)
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      // A line of only pipes is a table row's markup left over, as in a
      // report template shown in a listing.
      .filter((line) => !/^[|\s]*$/.test(line))
      .join('\n')
  );
}

// Replaces `pattern` until the text stops changing: removing one tag can
// join the pieces of another.
function untilStable(text: string, pattern: RegExp, by: string): string {
  for (let last = ''; last !== text;) {
    last = text;
    text = text.replace(pattern, by);
  }
  return text;
}
