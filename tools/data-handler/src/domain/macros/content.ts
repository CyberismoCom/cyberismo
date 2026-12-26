// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { RenderedContent, RenderOptions } from '@cyberismo/model';
import type { Checkout } from '../../state/checkout/checkout.js';
import { LogicUnavailableError } from '../../infra/logic/logic-backend.js';
import { evaluateMacros } from './registry.js';
import { RenderParts } from './parts.js';

/** The text that stands for content whose macros failed. */
export function macroErrorText(error: unknown, fallback: string): string {
  return `Macro error: ${error instanceof Error ? error.message : 'Unknown error'}\n\n${fallback}`;
}

/**
 * Evaluates the macros of `content`. Each interactive macro becomes a part
 * reference in the content and a part in `parts`, which holds only the
 * parts this render placed and the content refers to; a reference written
 * into the content by hand gets no part. A failing macro gives its error text
 * followed by the fallback instead, the error message and no parts. A
 * logic backend that cannot answer now fails the call instead.
 */
export async function evaluateContentMacros(
  checkout: Checkout,
  content: string,
  options: Omit<RenderOptions, 'mode'> & {
    mode: RenderOptions['mode'] | 'text';
  },
): Promise<RenderedContent> {
  const { fallback = content, ...context } = options;
  const parts = new RenderParts();
  try {
    return parts.finish(
      await evaluateMacros(content, { ...context, checkout, parts }),
    );
  } catch (error) {
    if (error instanceof LogicUnavailableError) throw error;
    return {
      content: macroErrorText(error, fallback),
      parts: {},
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}
