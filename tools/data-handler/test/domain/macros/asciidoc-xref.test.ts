// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  notExportedWarning,
  rewriteAsciidocCardXrefs,
} from '../../../src/domain/macros/asciidoc-xref.js';
import type { Checkout } from '../../../src/state/checkout/checkout.js';
import type { CardNode, Warning } from '@cyberismo/model';
import type { Mode } from '../../../src/shared/interfaces/macros.js';
import { ROOT } from '../../../src/shared/utils/constants.js';

function makeCard(key: string, title: string): CardNode {
  return {
    key,
    parent: ROOT,
    metadata: {
      title,
      cardType: '',
      workflowState: '',
      rank: '',
      links: [],
    },
    children: [],
  };
}

function makeProject(byKey: Record<string, CardNode>): Checkout {
  // Mirror the real tree.node contract: throw when the key is unknown,
  // never return undefined.
  const lookup = (k: string) => {
    const card = byKey[k];
    if (!card) {
      throw new Error(`Card not found: ${k}`);
    }
    return card;
  };
  return {
    treeOf: (k: string) => ({ node: () => lookup(k) }),
  } as unknown as Checkout;
}

describe('rewriteAsciidocCardXrefs', () => {
  // Receives the warnings of the calls that are given it.
  const warn = vi.fn();

  beforeEach(() => {
    warn.mockClear();
  });

  const checkout = makeProject({
    docs_12: makeCard('docs_12', 'Demo'),
    docs_2: makeCard('docs_2', 'Getting started tutorial'),
    decision_5: makeCard('decision_5', 'Decision Records'),
    bareword: makeCard('bareword', 'Bareword card'),
  });

  describe('inject mode', () => {
    it('rewrites to multi-project link with explicit label', () => {
      const out = rewriteAsciidocCardXrefs(
        'See xref:docs_12.adoc[Demo] please.',
        checkout,
        'inject',
        warn,
      );
      expect(out).toBe('See link:/projects/docs/cards/docs_12[Demo] please.');
    });

    it('falls back to card title when label is empty', () => {
      const out = rewriteAsciidocCardXrefs(
        'Read xref:docs_2.adoc[].',
        checkout,
        'inject',
        warn,
      );
      expect(out).toBe(
        'Read link:/projects/docs/cards/docs_2[Getting started tutorial].',
      );
    });

    it('preserves #anchor in the link target', () => {
      const out = rewriteAsciidocCardXrefs(
        'Jump to xref:docs_12.adoc#installation[Install].',
        checkout,
        'inject',
        warn,
      );
      expect(out).toBe(
        'Jump to link:/projects/docs/cards/docs_12#installation[Install].',
      );
    });

    it('handles multiple xrefs on the same line', () => {
      const out = rewriteAsciidocCardXrefs(
        '* xref:docs_12.adoc[Demo] * xref:docs_2.adoc[Tutorial]',
        checkout,
        'inject',
        warn,
      );
      expect(out).toBe(
        '* link:/projects/docs/cards/docs_12[Demo] * link:/projects/docs/cards/docs_2[Tutorial]',
      );
    });

    it('uses the target card key prefix, not the current project', () => {
      const out = rewriteAsciidocCardXrefs(
        'cross: xref:decision_5.adoc[ADR]',
        checkout,
        'inject',
        warn,
      );
      expect(out).toBe('cross: link:/projects/decision/cards/decision_5[ADR]');
    });
  });

  describe('staticSite mode', () => {
    it('emits the same multi-project link form', () => {
      const out = rewriteAsciidocCardXrefs(
        'xref:docs_12.adoc[Demo]',
        checkout,
        'staticSite',
        warn,
      );
      expect(out).toBe('link:/projects/docs/cards/docs_12[Demo]');
    });
  });

  describe('static (PDF) mode', () => {
    it('rewrites xref to an internal anchor reference with label', () => {
      const out = rewriteAsciidocCardXrefs(
        'See xref:docs_12.adoc[Demo].',
        checkout,
        'static',
        warn,
      );
      expect(out).toBe('See <<docs_12,Demo>>.');
    });

    it('emits a bare anchor reference when the label is empty', () => {
      const out = rewriteAsciidocCardXrefs(
        'Read xref:docs_2.adoc[].',
        checkout,
        'static',
        warn,
      );
      expect(out).toBe('Read <<docs_2>>.');
    });

    it('drops the #anchor part and warns once per target', () => {
      const out = rewriteAsciidocCardXrefs(
        'Jump to xref:docs_12.adoc#sec[Section] and xref:docs_12.adoc#again[Again].',
        checkout,
        'static',
        warn,
      );
      expect(out).toBe('Jump to <<docs_12,Section>> and <<docs_12,Again>>.');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({
        code: 'xref-anchor-dropped',
        details: { cardKey: 'docs_12', anchor: '#sec' },
      });
      expect(warn.mock.calls[0][0].message).toMatch(/anchor/i);
    });

    it('rewrites multiple xrefs on one line', () => {
      const out = rewriteAsciidocCardXrefs(
        '* xref:docs_12.adoc[Demo] * xref:docs_2.adoc[]',
        checkout,
        'static',
        warn,
      );
      expect(out).toBe('* <<docs_12,Demo>> * <<docs_2>>');
    });
  });

  describe('a target that is not part of the export', () => {
    const exported = new Set(['docs_12']);
    it.each([
      {
        given: 'static, with a label',
        mode: 'static',
        exported,
        input: 'See xref:docs_2.adoc[the tutorial].',
        output: 'See the tutorial.',
        warns: true,
      },
      {
        given: 'static, with no label',
        mode: 'static',
        exported,
        input: 'See xref:docs_2.adoc[].',
        output: 'See Getting started tutorial.',
        warns: true,
      },
      {
        given: 'staticSite',
        mode: 'staticSite',
        exported,
        input: 'See xref:docs_2.adoc#part[].',
        output: 'See Getting started tutorial.',
        warns: true,
      },
      {
        given: 'static, an anchor reference',
        mode: 'static',
        exported,
        input: 'See <<docs_2>> and <<docs_2,the tutorial>>.',
        output: 'See Getting started tutorial and the tutorial.',
        warns: true,
      },
      {
        given: 'static, an anchor reference to an exported card or no card',
        mode: 'static',
        exported,
        input: 'See <<docs_12>> and <<Some section>>.',
        output: 'See <<docs_12>> and <<Some section>>.',
        warns: false,
      },
      {
        given: 'an exported target',
        mode: 'static',
        exported,
        input: 'See xref:docs_12.adoc[].',
        output: 'See <<docs_12>>.',
        warns: false,
      },
      {
        given: 'no set',
        mode: 'staticSite',
        exported: undefined,
        input: 'See xref:docs_2.adoc[].',
        output:
          'See link:/projects/docs/cards/docs_2[Getting started tutorial].',
        warns: false,
      },
      {
        given: 'inject',
        mode: 'inject',
        exported,
        input: 'See xref:docs_2.adoc[].',
        output:
          'See link:/projects/docs/cards/docs_2[Getting started tutorial].',
        warns: false,
      },
    ] as const)('$given', ({ mode, exported, input, output, warns }) => {
      const warnings: Warning[] = [];
      expect(
        rewriteAsciidocCardXrefs(
          `${input} ${input}`,
          checkout,
          mode,
          (warning) => warnings.push(warning),
          exported,
        ),
      ).toBe(`${output} ${output}`);
      // Once for the two xrefs.
      expect(warnings).toEqual(warns ? [notExportedWarning('docs_2')] : []);
    });
  });

  describe('passthrough cases', () => {
    it('leaves content unchanged in validate mode', () => {
      const input = 'xref:docs_12.adoc[Demo]';
      expect(
        rewriteAsciidocCardXrefs(input, checkout, 'validate' as Mode, warn),
      ).toBe(input);
    });

    it('leaves bare <<anchor>> references untouched', () => {
      const input = 'See <<Data types of custom fields>> below.';
      expect(rewriteAsciidocCardXrefs(input, checkout, 'inject', warn)).toBe(
        input,
      );
    });

    it.each(['inject', 'staticSite', 'static'] as const)(
      'leaves xrefs in mermaid blocks as written in %s mode',
      (mode) => {
        const literal =
          '[mermaid]\r\n....\r\nA["xref:docs_12.adoc[Demo]"]\r\n....';
        const listing = '[mermaid,id]\n----\nB["<<docs_2,Tutorial>>"]\n----';
        const out = rewriteAsciidocCardXrefs(
          `${literal}\n\nSee xref:docs_12.adoc[Demo].\n\n${listing}`,
          checkout,
          mode,
          warn,
          new Set(['docs_12']),
        );
        const outside =
          mode === 'static'
            ? '<<docs_12,Demo>>'
            : '/projects/docs/cards/docs_12[Demo]';
        expect(out).toBe(
          `${literal}\n\nSee ${mode === 'static' ? '' : 'link:'}${outside}.\n\n${listing}`,
        );
      },
    );
  });

  describe('unknown / unparseable keys', () => {
    it('passes through xrefs whose target is not a known card and warns', () => {
      const input = 'xref:missing_99.adoc[Missing]';
      const out = rewriteAsciidocCardXrefs(input, checkout, 'inject', warn);
      expect(out).toBe(input);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatchObject({
        code: 'xref-unresolved',
        details: { cardKey: 'missing_99' },
      });
    });

    it('warns once per unique unknown key', () => {
      const input =
        'xref:missing_99.adoc[A] and xref:missing_99.adoc[B] and xref:gone_1.adoc[C]';
      rewriteAsciidocCardXrefs(input, checkout, 'inject', warn);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('passes through xrefs whose key lacks a module prefix and warns', () => {
      // moduleNameFromCardKey throws on keys with no `_` separator. A card lookup
      // would still succeed if such a key exists, but we cannot form a project
      // URL. Treat it as a non-card target.
      const input = 'xref:bareword.adoc[Bare]';
      const out = rewriteAsciidocCardXrefs(input, checkout, 'inject', warn);
      expect(out).toBe(input);
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls[0][0]).toMatchObject({
        code: 'xref-unresolved',
        details: { cardKey: 'bareword' },
      });
    });
  });
});
