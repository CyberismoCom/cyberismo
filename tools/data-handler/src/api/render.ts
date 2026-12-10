// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { RenderedContent, RenderOptions, Warning } from '@cyberismo/model';
import type { Checkout } from '../state/checkout/checkout.js';
import {
  evaluateContentMacros,
  rewriteAsciidocCardXrefs,
} from '../domain/macros/index.js';
import { read } from '../infra/tx/rw-lock.js';
import {
  renderCardContent,
  type CardContentOptions,
} from '../domain/cards/index.js';
import type { ContextOption } from './queries.js';
import { requires, type Permits } from './authorization.js';

/** How a card's content is rendered for a view; see Render.card. */
export type CardRenderOptions = Omit<CardContentOptions, 'context' | 'mode'> &
  ContextOption & {
    /** 'inject' for the app (the default), 'staticSite' for a site export. */
    mode?: CardContentOptions['mode'];
  };

/**
 * Card content rendering of one handle. Holds no state of its own.
 */
export class Render {
  /** @internal */
  constructor(
    private readonly checkout: Checkout,
    private readonly permits: Permits,
  ) {}

  /**
   * A card's content as AsciiDoc for a view: its macros evaluated, its
   * mermaid blocks made HTML passthrough if asked, and its xrefs to other
   * cards rewritten into links. A failing macro gives its error text
   * followed by the fallback instead, and the error message.
   * @param options.context 'localApp' by default.
   * @throws CardNotFoundError if the project does not hold the card.
   */
  @requires('project.read')
  @read
  public async card(
    cardKey: string,
    options: CardRenderOptions = {},
  ): Promise<RenderedContent> {
    const { context = 'localApp', mode = 'inject', ...rest } = options;
    return renderCardContent(this.checkout, cardKey, {
      ...rest,
      context,
      mode,
    });
  }

  /**
   * Evaluates the macros of `content`. A failing macro gives its error text
   * followed by the fallback instead, and the error message. A logic backend
   * that cannot answer now fails the call instead.
   */
  @requires('project.read')
  @read
  public async macros(
    content: string,
    options: RenderOptions,
  ): Promise<RenderedContent> {
    return evaluateContentMacros(this.checkout, content, options);
  }

  /**
   * Rewrites the native xrefs to other cards in `content` into links. In a
   * static export, an xref to a card that is not in `options.exported` becomes
   * plain text; an undefined set means the whole project.
   * @returns the content, and warnings: the xrefs it could not resolve.
   */
  @requires('project.read')
  @read
  public async xrefs(
    content: string,
    mode: RenderOptions['mode'],
    options: { exported?: ReadonlySet<string> } = {},
  ): Promise<{ content: string; warnings: Warning[] }> {
    const warnings: Warning[] = [];
    return {
      content: rewriteAsciidocCardXrefs(
        content,
        this.checkout,
        mode,
        (warning) => warnings.push(warning),
        options.exported,
      ),
      warnings,
    };
  }
}
