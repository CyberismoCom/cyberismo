// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createImage, validateMacroContent } from '../registry.js';

import type { MacroGenerationContext } from '../../../shared/interfaces/macros.js';
import macroMetadata from '@cyberismo/model/macros/scoreCard/metadata';
import BaseMacro from '../base-macro.js';
import { asciidocLiteral } from '../asciidoc-literal.js';
import type TaskQueue from '../task-queue.js';
import { scoreCard } from '../../../shared/svg/index.js';
import { sanitizeSvgBase64 } from '../../../shared/utils/sanitize-svg.js';
import type { ScoreCardOptions } from '@cyberismo/model';

class ScoreCardMacro extends BaseMacro {
  constructor(tasksQueue: TaskQueue) {
    super(macroMetadata, tasksQueue);
  }
  handleValidate = (_: MacroGenerationContext, data: string) => {
    this.validate(data);
  };

  // The words of the picture: title, value with unit, legend.
  protected override handleText = async (
    _: MacroGenerationContext,
    input: unknown,
  ) => {
    const { title, value, unit, legend } = this.validate(input);
    const figure = unit ? `${value} ${unit}` : `${value}`;
    return `${[literal(title), figure, literal(legend)].filter(Boolean).join(' ')}\n\n`;
  };

  handleStatic = async (context: MacroGenerationContext, input: unknown) => {
    const options = this.validate(input);
    return createImage(
      await sanitizeSvgBase64(scoreCard(options), { removeSize: false }),
      context.mode,
      false,
    );
  };

  private validate(input: unknown): ScoreCardOptions {
    return validateMacroContent<ScoreCardOptions>(this.metadata, input);
  }
}

export default ScoreCardMacro;

// Words the macro's author wrote, shown as written; none for no words.
function literal(text: string | undefined): string {
  return text ? asciidocLiteral(text) : '';
}
