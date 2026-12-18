// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { asciidocToText } from '../../../src/infra/render/asciidoc-text.js';

describe('asciidocToText', () => {
  it.each<[string, string, string]>([
    ['nothing', '  \n', ''],
    [
      'markup and entities',
      '= Title\n\nSome *bold* and _em_ text &amp; more.\n\n* one\n* two',
      'Title\nSome bold and em text & more.\none\ntwo',
    ],
    [
      'a table, one line per row, without pipes',
      '|===\n| Name | State\n\n| Alpha | Open\n| Beta | Closed\n|===',
      'Name State\nAlpha Open\nBeta Closed',
    ],
    [
      'an AsciiDoc-style table, one line per row',
      '[cols="a,a"]\n|===\n|one |two\n|three |four\n|===',
      'one two\nthree four',
    ],
    ['lines of symbols only', '✓\n\n—', '✓\n—'],
    [
      'encoded braces, as text',
      'pass:[&#123;&#123;name&#125;&#125;]',
      '{{name}}',
    ],
    [
      'attributes, as their values',
      ':product: Cyberismo\n\nUse {product} today.',
      'Use Cyberismo today.',
    ],
    [
      'Handlebars tags, dropped',
      'Show {{{name}}} and {{#if a}}this{{/if}}.',
      'Show and this.',
    ],
    [
      'a report template row shown in a listing',
      '----\n|{{this.workflowState}}\n----',
      '',
    ],
    [
      'a report template table',
      '|===\n| Title | State\n\n{{#each results}}\n|{{this.title}}\n|{{this.workflowState}}\n{{/each}}\n|===',
      'Title State',
    ],
    [
      'pictures, scripts and styles',
      'Before\n\nimage::data:image/png;base64,AAAA[]\n\n++++\n<svg><text>label</text></svg><script>x()</script><style>p{}</style>\n++++\n\nAfter',
      'Before\nAfter',
    ],
    [
      'broken and nested tags, with no tag left',
      '++++\n<scr<script>ipt>alert(1)</script> a &lt; b\n++++',
      'scr a < b',
    ],
    [
      'a tag with a > in a quoted attribute',
      '++++\n<span title="a > b">Visible</span>\n++++',
      'Visible',
    ],
    [
      'video and audio, without their fallback text',
      'Before\n\nvideo::clip.mp4[]\n\naudio::sound.mp3[]\n\nAfter',
      'Before\nAfter',
    ],
  ])('gives the text of %s', async (_, adoc, expected) => {
    expect(await asciidocToText(adoc)).toBe(expected);
  });
});
