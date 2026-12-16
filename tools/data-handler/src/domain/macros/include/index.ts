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

export default class IncludeMacro extends BaseMacro {
  constructor(tasksQueue: TaskQueue) {
    super(macroMetadata, tasksQueue);
  }

  handleValidate = (_: MacroGenerationContext, input: unknown) => {
    this.validate(input);
  };

  handleStatic = async (
    context: MacroGenerationContext,
    input: unknown,
  ): Promise<string> => {
    const options = this.validate(input);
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
    const content = await this.generateCardContent(
      options,
      cardContent(context.checkout, options.cardKey),
      newContext,
    );
    const nest = options.headingLevels === 'nest';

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

    const discrete = options.pageTitles === 'discrete';
    // Nesting and the offset shift the content together, so that it is capped once
    const adjustedContent =
      this.adjustTitles(`\n\n${anchor}${title}`, levelOffset, discrete) +
      this.adjustTitles(
        content,
        levelOffset + (nest ? this.nestShift(content) : 0),
        discrete,
        nest,
      );
    return options.whitespace === 'trim'
      ? adjustedContent.trim()
      : adjustedContent;
  };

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

  // Adjust asciidoc titles to match the level offset. Titles that would go
  // deeper than Asciidoctor allows stay at the deepest level, or are made
  // discrete with 'keepBelow' so that they stay below the title they follow.
  private adjustTitles(
    content: string,
    levelOffset: number,
    discrete: boolean,
    keepBelow = false,
  ) {
    return this.mapTitles(content, (level, text) => {
      const newLevel = Math.max(1, level + levelOffset);
      const maxLevel = MAX_LEVEL_OFFSET + 1;
      const isDiscrete = discrete || (keepBelow && newLevel > maxLevel);
      return `${isDiscrete ? '[discrete]\n' : ''}${'='.repeat(Math.min(newLevel, maxLevel))} ${text}`;
    });
  }

  // How much to shift the titles so that the shallowest section is a level
  // below the card title; discrete headings are not sections, so they do not count
  private nestShift(content: string) {
    const levels = this.titles(content).flatMap(({ title }) =>
      title && !title.discrete ? [title.level] : [],
    );
    return levels.length > 0 ? 2 - Math.min(...levels) : 0;
  }

  // Replace each section title, as level and text, with what 'replace' returns
  private mapTitles(
    content: string,
    replace: (level: number, text: string) => string,
  ) {
    return this.titles(content)
      .map(({ line, title }) =>
        title ? replace(title.level, title.text) : line,
      )
      .join('\n');
  }

  // The lines of the content, with the level and text of the section titles
  private titles(content: string): {
    line: string;
    title?: { level: number; text: string; discrete: boolean };
  }[] {
    let verbatimTerminator: string | undefined;
    return content.split('\n').map((line, index, lines) => {
      if (verbatimTerminator) {
        if (line.trimEnd() === verbatimTerminator) {
          verbatimTerminator = undefined;
        }
        return { line };
      }
      verbatimTerminator = verbatimBlockTerminator(line);
      // A section title starts at column 0 and has a space after the marker;
      // this excludes block delimiters such as '====' and '#highlighted#' text
      const match = verbatimTerminator
        ? null
        : line.match(/^([=#]{1,6})[ \t]+(\S.*?)\s*$/);
      if (!match) {
        return { line };
      }
      // A [discrete] or [float] attribute line above makes it a discrete heading
      const discrete = /^\[(discrete|float)\b[^\]]*\]\s*$/.test(
        lines[index - 1] ?? '',
      );
      return {
        line,
        title: { level: match[1].length, text: match[2], discrete },
      };
    });
  }
}
