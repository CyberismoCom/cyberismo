// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../state/checkout/checkout.js';
import type {
  MacroError,
  MacroFailsCheckError,
  MacroNeedsCardError,
} from '../exceptions/index.js';
import type { LogicUnavailableError } from '../../infra/logic/logic-backend.js';
import type { Context, QueryResult, RenderedPart } from '@cyberismo/model';

export type Mode = 'validate' | 'static' | 'inject' | 'staticSite' | 'text';

export interface MacroGenerationContext {
  context: Context;
  checkout: Checkout;
  mode: Mode;
  cardKey: string;
  maxTries?: number;
  // Card query results by card key, shared by one evaluation and its nested ones
  cardQueries?: Map<string, Promise<QueryResult<'card'>[]>>;
  // Where interactive macros are placed, shared by one evaluation and its nested ones
  parts?: PartSink;
  // A check report: a macro error fails the run instead of showing in the content
  failOnMacroError?: boolean;
  // In a text render, the cards on the page so far, shared by one evaluation
  // and its nested ones, and how deep in includes this evaluation is
  included?: Set<string>;
  includeDepth?: number;
}

/** Records the parts of one render and hands out references to them. */
export interface PartSink {
  /** Records a part and returns the reference to put in the content. */
  place(part: RenderedPart, display: 'block' | 'inline'): string;
  /**
   * `text` with each reference this sink placed made plain, so that it gets
   * no part: for text that repeats a macro's input, such as an error.
   */
  plain(text: string): string;
}

export interface MacroTaskState {
  globalId: string;
  localId: number;
  promise: Promise<void>;
  placeholder: string;
  promiseResult: string | null;
  macro: string;
  parameters: string;
  // A logic backend that cannot answer now is kept as it is.
  error:
    | MacroError
    | LogicUnavailableError
    | MacroNeedsCardError
    | MacroFailsCheckError
    | null;
}

// Handlebars options is not documented
// It contains various context specific parameters
export interface HandlebarsOptions {
  fn: (arg0: unknown) => string;
}
