// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../state/checkout/checkout.js';
import type { Mode } from '../../shared/interfaces/macros.js';
import { moduleNameFromCardKey } from '../../shared/utils/card-utils.js';
import { transformOutsideMermaidBlocks } from '../../shared/utils/mermaid-renderer.js';
import { cardNode } from '../cards/read.js';
import { asciidocLiteral } from './asciidoc-literal.js';

// xref:<cardKey>.adoc[<label>] or xref:<cardKey>.adoc#<anchor>[<label>]
// Card key chars: word chars plus hyphen. Anchor (optional) is anything up to
// '[' that isn't a bracket. Label may be empty.
const NATIVE_CARD_XREF = /xref:([\w-]+)\.adoc(#[^[\]]+)?\[([^\]]*)\]/g;
// <<cardKey>> or <<cardKey,label>>: a reference to a card's anchor in a PDF.
const CARD_ANCHOR_REF = /<<([\w-]+)(?:,([^>]*))?>>/g;

/** The warning for links to a card that is not part of an export. */
export function notExportedWarning(cardKey: string): string {
  return `card "${cardKey}" is not part of this export; links to it are rendered as text`;
}

// What stands for a link to a card as text: its label, else the card's
// title, else its key.
const shownText = (
  label: string | undefined,
  title: string | undefined,
  cardKey: string,
) => (label ? label : (title ?? cardKey));

// As shownText, with the title shown literally: a title is no AsciiDoc.
const plainText = (
  label: string | undefined,
  title: string | undefined,
  cardKey: string,
) => (label ? label : asciidocLiteral(title ?? cardKey));

type RewriteMode = 'inject' | 'staticSite' | 'static' | 'text';

function isRewriteMode(mode: Mode): mode is RewriteMode {
  return (
    mode === 'inject' ||
    mode === 'staticSite' ||
    mode === 'static' ||
    mode === 'text'
  );
}

/**
 * Rewrites native AsciiDoc cross-references that point at Cyberismo cards
 * (`xref:<cardKey>.adoc[...]`) into a form Asciidoctor can render correctly:
 *
 * - `inject` / `staticSite` → `link:/projects/<projectPrefix>/cards/<cardKey>[...]`
 *   matching the React app's multi-project route. The project prefix is
 *   derived from the target card's key.
 * - `static` (PDF) → `<<cardKey,label>>` (or `<<cardKey>>` when the label is
 *   empty), targeting the `[[cardKey]]` anchor declared by the include macro
 *   for each card in the PDF source.
 * - `text` → the label, or else the card's title, as plain text; so does a
 *   `<<cardKey>>` reference to a card.
 * - any other mode → content returned unchanged.
 *
 * In `static` and `staticSite` mode, a card that is not in `exported` has no
 * page or anchor in the export, so its xref becomes plain text: the label, or
 * else the card's title. In `static` mode so does a `<<cardKey>>` reference to
 * its anchor, as the xref macro writes it. An undefined `exported` means the
 * whole project.
 *
 * Mermaid blocks are left as written: an xref in a diagram is diagram text.
 *
 * Unresolvable targets, and targets left out of the export, are reported
 * through `onWarning`, once per target.
 */
export function rewriteAsciidocCardXrefs(
  content: string,
  checkout: Checkout,
  mode: Mode,
  onWarning: (message: string) => void = console.warn,
  exported?: ReadonlySet<string>,
): string {
  if (!isRewriteMode(mode)) {
    return content;
  }

  const warned = new Set<string>();
  const anchorDropWarned = new Set<string>();
  const notExportedWarned = new Set<string>();
  const findCard = (cardKey: string) => {
    try {
      return cardNode(checkout, cardKey);
    } catch {
      return undefined;
    }
  };
  // The text that stands for a card left out of the export, warned once.
  const notExported = (
    cardKey: string,
    label: string,
    title: string | undefined,
  ) => {
    if (!notExportedWarned.has(cardKey)) {
      notExportedWarned.add(cardKey);
      onWarning(notExportedWarning(cardKey));
    }
    return shownText(label, title, cardKey);
  };

  const rewrite = (text: string) => {
    const rewritten = text.replace(
      NATIVE_CARD_XREF,
      (match, cardKey: string, anchor: string | undefined, label: string) => {
        const card = findCard(cardKey);

        if (!card) {
          if (!warned.has(cardKey)) {
            warned.add(cardKey);
            onWarning(
              `xref target "${cardKey}.adoc" does not match a known card; leaving link unchanged`,
            );
          }
          return match;
        }

        if (mode === 'text') {
          return plainText(label, card.metadata?.title, cardKey);
        }

        if (mode !== 'inject' && exported && !exported.has(cardKey)) {
          return notExported(cardKey, label, card.metadata?.title);
        }

        if (mode === 'static') {
          if (anchor && !anchorDropWarned.has(cardKey)) {
            anchorDropWarned.add(cardKey);
            onWarning(
              `xref to "${cardKey}.adoc${anchor}" includes an in-card anchor that cannot be resolved in PDF output; dropping anchor`,
            );
          }
          return label !== '' ? `<<${cardKey},${label}>>` : `<<${cardKey}>>`;
        }

        let projectPrefix: string;
        try {
          projectPrefix = moduleNameFromCardKey(cardKey);
        } catch {
          if (!warned.has(cardKey)) {
            warned.add(cardKey);
            onWarning(
              `xref target "${cardKey}.adoc" has no module prefix; leaving link unchanged`,
            );
          }
          return match;
        }

        const linkText = shownText(label, card.metadata?.title, cardKey);
        const target = `/projects/${projectPrefix}/cards/${cardKey}${anchor ?? ''}`;
        return `link:${target}[${linkText}]`;
      },
    );

    if (mode === 'text') {
      return rewritten.replace(
        CARD_ANCHOR_REF,
        (match, cardKey: string, label: string | undefined) => {
          const card = findCard(cardKey);
          if (!card) return match;
          return plainText(label, card.metadata?.title, cardKey);
        },
      );
    }
    if (mode !== 'static' || !exported) {
      return rewritten;
    }
    return rewritten.replace(
      CARD_ANCHOR_REF,
      (match, cardKey: string, label: string | undefined) => {
        if (exported.has(cardKey)) return match;
        const card = findCard(cardKey);
        return card
          ? notExported(cardKey, label ?? '', card.metadata?.title)
          : match;
      },
    );
  };
  return transformOutsideMermaidBlocks(content, rewrite);
}
