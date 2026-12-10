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
import { vegaLogger } from '../../../shared/utils/vega-logger.js';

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
      {
        renderer: 'none',
        loader,
        expr: expressionInterpreter,
        logger: vegaLogger(this.logger),
      },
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
    return createImage(await sanitizeSvgBase64(svg), context.mode, false);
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
