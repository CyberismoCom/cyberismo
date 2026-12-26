// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Everything outside letters, digits and spaces becomes a numeric entity, so
// no AsciiDoc or macro syntax survives. A character missing from the allowlist
// only costs a needless entity, so punctuation is not added to it. Numeric,
// because asciidoctor-pdf rejects named entities beyond amp, apos, gt, lt,
// nbsp and quot.
export const encode = (line: string) =>
  line.replace(/[^\p{L}\p{N} ]/gu, (c) => `&#${c.codePointAt(0)};`);

/**
 * AsciiDoc that shows `text` exactly as written: each line is its own
 * passthrough, so a line cannot start a block, comment or heading; ` +`
 * keeps the line breaks.
 */
export const asciidocLiteral = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `pass:[${encode(line)}]`)
    .join(' +\n');
