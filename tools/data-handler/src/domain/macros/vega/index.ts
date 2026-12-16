// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MacroGenerationContext } from '../../../shared/interfaces/macros.js';
import BaseMacro from '../base-macro.js';
import macroMetadata from '@cyberismo/model/macros/vega/metadata';
import type TaskQueue from '../task-queue.js';
import { createImage, validateMacroContent } from '../registry.js';
import { placeMacro } from '../parts.js';
import { sanitizeSvgBase64 } from '../../../shared/utils/sanitize-svg.js';
import type { VegaMacroInput } from '@cyberismo/model';
import { InlineOnlyLoader } from './loader.js';

// The body text colour of the PDF theme, which 'currentColor' stands for there
const DOCUMENT_TEXT_COLOR = '#333333';
// light-dark(<light>, <dark>) in any case, where either colour may itself be a function such as rgb().
// No two parts can match the same character, so matching stays linear on card input.
const LIGHT_DARK =
  /light-dark\(([^(),]*(?:\([^()]*\)[^(),]*)*),(?:[^()]|\([^()]*\))*\)/gi;

// The attributes that can hold a colour; chart text is left as written.
const COLOR_ATTRIBUTE = /\b(fill|stroke|color|stop-color|style)="([^"]*)"/g;

// The PDF renderer does not know CSS colour functions and draws them black, so
// a light page gets the light colour and the theme's text colour.
function resolveDocumentColors(svg: string) {
  return svg.replace(
    COLOR_ATTRIBUTE,
    (_, name: string, value: string) =>
      `${name}="${value
        .replace(LIGHT_DARK, (_, light: string) => light.trim())
        .replace(/currentcolor/gi, DOCUMENT_TEXT_COLOR)}"`,
  );
}

class VegaMacro extends BaseMacro {
  constructor(tasksQueue: TaskQueue) {
    super(macroMetadata, tasksQueue);
  }

  handleValidate = (_: MacroGenerationContext, input: unknown) => {
    this.validate(input);
  };

  handleStatic = async (context: MacroGenerationContext, input: unknown) => {
    const options = this.validate(input) as VegaMacroInput;
    const [vega, { expressionInterpreter }] = await Promise.all([
      import('vega'),
      import('vega-interpreter'),
    ]);
    const loader = new InlineOnlyLoader();
    // ast and expr: interpret the spec's expressions instead of compiling
    // them into JavaScript functions.
    const view = new vega.View(
      vega.parse(options.spec, undefined, { ast: true }),
      { renderer: 'none', loader, expr: expressionInterpreter },
    );
    let svg: string;
    try {
      svg = await view.toSVG();
    } finally {
      // Stops the view's timers, which would otherwise run on after the render.
      view.finalize();
    }
    if (loader.refused.length > 0) {
      throw new Error(
        `A chart rendered on the server can only use data written into its spec ('values'). Not loaded: ${loader.refused.join(', ')}`,
      );
    }
    return createImage(
      await sanitizeSvgBase64(
        context.context === 'exportedDocument'
          ? resolveDocumentColors(svg)
          : svg,
      ),
      context.mode,
      false,
    );
  };

  handleInject = async (context: MacroGenerationContext, input: unknown) => {
    const options = this.validate(input) as VegaMacroInput;
    return placeMacro(context, this.metadata, options);
  };

  private validate(input: unknown): VegaMacroInput {
    return validateMacroContent<VegaMacroInput>(this.metadata, input);
  }
}

export default VegaMacro;
