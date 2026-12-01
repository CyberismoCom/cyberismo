// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createHash, randomBytes } from 'node:crypto';

import { PART_REFERENCE } from '@cyberismo/model';
import type {
  MacroMetadata,
  MacroName,
  RenderedPart,
  RenderedParts,
} from '@cyberismo/model';

import type { PartSink } from '../../shared/interfaces/macros.js';

/**
 * The id of a part: the SHA-256 of its JSON, in lowercase hex. Everything that
 * changes what a part does is in the part, so two parts that behave
 * differently never share an id.
 */
export function partId(part: RenderedPart): string {
  return createHash('sha256').update(JSON.stringify(part)).digest('hex');
}

/**
 * The parts of one render. A part placed here is referred to with a tag that
 * holds a random nonce of this render, and `finish` turns only those tagged
 * references into part references. A reference in the content that the
 * server did not place in this render, such as one a user wrote, or one in
 * the output of a macro that failed afterwards, gets no part, even when the
 * user worked out the id.
 *
 * A tagged reference reaches the content only in the result of a macro that
 * succeeded: every macro error goes through `handleMacroError`, which makes
 * the references in its text plain. A macro that turns its own failure into a
 * result must do the same.
 */
export class RenderParts implements PartSink {
  private readonly tag = `${PART_REFERENCE}-${randomBytes(16).toString('hex')}`;
  private readonly placed = new Map<string, RenderedPart>();
  private readonly pattern = new RegExp(
    `${this.tag}(::?)([0-9a-f]{64})\\[\\]`,
    'g',
  );

  /** Records a part and returns the tagged reference to it. */
  place(part: RenderedPart, display: 'block' | 'inline'): string {
    const id = partId(part);
    this.placed.set(id, part);
    return display === 'block'
      ? `\n\n${this.tag}::${id}[]\n\n`
      : `${this.tag}:${id}[]`;
  }

  /**
   * Turns the tagged references in `content` into part references, in one
   * pass, and returns the content with the parts those references name.
   */
  finish(content: string): { content: string; parts: RenderedParts } {
    const parts: RenderedParts = {};
    const finished = content.replace(this.pattern, (whole, colons, id) => {
      const part = this.placed.get(id);
      if (!part) return whole;
      parts[id] = part;
      return `${PART_REFERENCE}${colons}${id}[]`;
    });
    return { content: finished, parts };
  }

  /** `text` with each tagged reference as a plain one, which gets no part. */
  plain(text: string): string {
    return text.replace(this.pattern, `${PART_REFERENCE}$1$2[]`);
  }
}

/**
 * Records an interactive macro as a part of the render and returns the
 * reference to it: a block reference on its own line, or an inline one inside
 * its paragraph or table cell. Only `RenderParts.finish` makes the reference
 * one the app resolves.
 */
export function placeMacro(
  context: { parts?: PartSink },
  macro: MacroMetadata,
  options: object,
  display: 'block' | 'inline' = 'block',
): string {
  const parts = context.parts ?? new RenderParts();
  return parts.place(
    {
      kind: 'macro',
      macro: macro.name as MacroName,
      options,
    },
    display,
  );
}
