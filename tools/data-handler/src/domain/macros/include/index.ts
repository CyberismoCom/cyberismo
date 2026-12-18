// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { evaluateMacros, validateMacroContent } from '../registry.js';

import type { IncludeMacroOptions } from '@cyberismo/model';
import type { MacroGenerationContext } from '../../../shared/interfaces/macros.js';
import macroMetadata from '@cyberismo/model/macros/include/metadata';
import BaseMacro from '../base-macro.js';
import type TaskQueue from '../task-queue.js';
import { MAX_LEVEL_OFFSET } from '../../../shared/utils/constants.js';
import { escapeCsvField } from '../../../shared/utils/csv.js';
import { escapeJsonString } from '../../../shared/utils/json.js';
import {
  closeUnterminatedBlock,
  verbatimBlockTerminator,
} from '../../../shared/utils/asciidoc-blocks.js';
import { cardNode, cardContent } from '../../cards/read.js';

// How deep includes go in a text render; an include past it gives nothing.
const MAX_TEXT_INCLUDE_DEPTH = 10;

export default class IncludeMacro extends BaseMacro {
  constructor(tasksQueue: TaskQueue) {
    super(macroMetadata, tasksQueue);
  }

  handleValidate = (_: MacroGenerationContext, input: unknown) => {
    this.validate(input);
  };

  // The text render shows each card's text once: an include of a card whose
  // text is already on the page gives nothing. A title-only include shows no
  // text. An escaped one is data for another macro, not the page: it is
  // always given, and the cards in it count apart from the page's.
  protected override handleText = async (
    context: MacroGenerationContext,
    input: unknown,
  ): Promise<string> => {
    const options = this.validate(input);
    const { cardKey, title, escape } = options;
    const includeDepth = (context.includeDepth ?? 0) + 1;
    if (includeDepth > MAX_TEXT_INCLUDE_DEPTH) {
      return '';
    }
    if (escape) {
      return this.include(
        { ...context, includeDepth, included: new Set([cardKey]) },
        options,
      );
    }
    const included = context.included!;
    if (included.has(cardKey)) {
      return '';
    }
    // Marked before its text renders, so that an include of it there stops.
    const showsText = title !== 'only';
    if (showsText) included.add(cardKey);
    try {
      return await this.include({ ...context, includeDepth }, options);
    } catch (error) {
      if (showsText) included.delete(cardKey);
      throw error;
    }
  };

  handleStatic = async (context: MacroGenerationContext, input: unknown) =>
    this.include(context, this.validate(input));

  private async include(
    context: MacroGenerationContext,
    options: IncludeMacroOptions,
  ): Promise<string> {
    if (!options.title) {
      options.title = 'include';
    }
    if (!options.pageTitles) {
      options.pageTitles = 'normal';
    }

    // Validate incompatible option combinations
    if (options.escape && options.title !== 'exclude') {
      throw new Error(
        'The "escape" option can only be used with "title": "exclude". ' +
          'Escaping is meant for embedding raw content in JSON/CSV documents, not for generating AsciiDoc output.',
      );
    }
    const newContext = {
      ...context,
      cardKey: options.cardKey,
    };
    const card = this.getCard(options.cardKey, context);
    const anchor = this.generateAnchor(options);
    const title = this.generateTitle(options, card.metadata?.title);
    const included = await this.generateCardContent(
      options,
      cardContent(context.checkout, options.cardKey),
      newContext,
    );

    // Skip the leading newlines if trim is enabled
    const content = `\n\n${anchor}${title}${included}`;

    let levelOffset = 0;
    if (options.levelOffset) {
      levelOffset = parseInt(options.levelOffset, 10);
      if (isNaN(levelOffset)) {
        throw new Error(`Invalid level offset: ${options.levelOffset}`);
      }
      levelOffset = Math.min(
        Math.max(levelOffset, -MAX_LEVEL_OFFSET),
        MAX_LEVEL_OFFSET,
      );
    }

    const adjustedContent = this.adjustTitles(
      content,
      levelOffset,
      options.pageTitles === 'discrete',
    );
    return options.whitespace === 'trim'
      ? adjustedContent.trim()
      : adjustedContent;
  }

  private validate(input: unknown): IncludeMacroOptions {
    return validateMacroContent<IncludeMacroOptions>(this.metadata, input);
  }

  private generateAnchor(options: IncludeMacroOptions): string {
    return options.title !== 'exclude' && options.pageTitles === 'normal'
      ? `[[${options.cardKey}]]\n`
      : '';
  }

  private generateTitle(
    options: IncludeMacroOptions,
    cardTitle?: string,
  ): string {
    if (options.title === 'only' || options.title === 'include') {
      return `= ${cardTitle}\n\n`;
    }
    return '';
  }

  private async generateCardContent(
    options: IncludeMacroOptions,
    cardContent: string | undefined,
    context: MacroGenerationContext,
  ): Promise<string> {
    if (options.title !== 'only') {
      const content = await evaluateMacros(cardContent ?? '', context, true);
      if (options.escape === 'json') {
        return escapeJsonString(content);
      } else if (options.escape === 'csv') {
        return escapeCsvField(content);
      }
      // Keep a block left open in the included card from swallowing what follows
      return closeUnterminatedBlock(content);
    }
    return '';
  }

  private getCard(cardKey: string, context: MacroGenerationContext) {
    return cardNode(context.checkout, cardKey);
  }

  // Adjust asciidoc titles to match the level offset
  private adjustTitles(
    content: string,
    levelOffset: number,
    discrete: boolean,
  ) {
    const lines = content.split('\n');
    let verbatimTerminator: string | undefined;
    const adjustedLines = lines.map((line) => {
      if (verbatimTerminator) {
        if (line.trimEnd() === verbatimTerminator) {
          verbatimTerminator = undefined;
        }
        return line;
      }
      verbatimTerminator = verbatimBlockTerminator(line);
      // A section title starts at column 0 and has a space after the marker;
      // this excludes block delimiters such as '====' and '#highlighted#' text
      const match = verbatimTerminator
        ? null
        : line.match(/^([=#]{1,6})[ \t]+(\S.*?)\s*$/);
      if (match) {
        const currentLevel = match[1].length;
        const newLevel = Math.min(
          Math.max(1, currentLevel + levelOffset),
          MAX_LEVEL_OFFSET + 1,
        );
        const equals = '='.repeat(newLevel);
        return `${discrete ? '[discrete]\n' : ''}${equals} ${match[2]}`;
      }
      return line;
    });
    return adjustedLines.join('\n');
  }
}
