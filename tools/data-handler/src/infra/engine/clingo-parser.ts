// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { DataType, BaseResult, ParseResult } from '@cyberismo/model';

/**
 * This function reverses the encoding made by the "encodeClingoValue" function
 */
export function decodeClingoValue(value: string) {
  return value.replace(/\\([n\\"])/g, (_, char) => {
    if (char === 'n') {
      return '\n';
    }
    return char;
  });
}
// Enums and lists are handled by the query language
type FieldDataType = Omit<DataType, 'list' | 'enum'> | 'stringList';

// Names come from query output, so assigning them as properties must not
// reach an object's prototype setter.
function isSafeName(name: string) {
  return name !== '__proto__';
}

class ClingoParser {
  private keywords = [
    'queryError',
    'result',
    'childResult',
    'childObject',
    'field',
    'childResultCollection',
    'order',
    'exitCode',
  ];

  private result: ParseResult<BaseResult> = {
    results: [],
    error: null,
  };

  // The queue now stores the parameters instead of functions
  private resultQueue: { key: string }[] = [];
  private childResultQueue: {
    parentKey: string;
    childKey: string;
    collection: string;
  }[] = [];
  private childObjectQueue: {
    parentKey: string;
    name: string;
    collection: string;
  }[] = [];
  private tempResults = new Map<string, BaseResult>();
  private orderQueue: {
    level: number;
    collection: string;
    fieldIndex: number;
    field: string;
    direction: 'ASC' | 'DESC';
  }[] = [];
  private collections: Set<string> = new Set();
  private exitCodes: number[] = [];
  private reset() {
    this.result = {
      results: [],
      error: null,
    };
    this.resultQueue = [];
    this.childResultQueue = [];
    this.childObjectQueue = [];
    this.tempResults = new Map();
    this.orderQueue = [];
    this.collections = new Set();
    this.exitCodes = [];
  }

  /**
   * Command handlers for each possible keyword
   * All of them will get parameters as strings
   * You can trust that clingo will always provide the correct number of parameters / types
   */
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  private commandHandlers: Record<string, Function> = {
    // Gets the raw argument, quotes included: a string such as "0" is not an
    // integer, and stays NaN, which is out of range.
    exitCode: (code: string) => {
      this.exitCodes.push(
        /^-?[0-9]+$/.test(code.trim()) ? parseInt(code, 10) : NaN,
      );
    },
    queryError: (message: string, ...params: string[]) => {
      this.result.error = `${message}${params.length > 1 ? ` ${params.join(', ')}` : ''}`;
    },
    result: (key: string) => {
      this.resultQueue.push({ key });
    },
    childResult: (parentKey: string, childKey: string, collection: string) => {
      if (!isSafeName(collection)) return;
      this.childResultQueue.push({ parentKey, childKey, collection });
      this.collections.add(collection);
    },
    childResultCollection: (parentKey: string, collection: string) => {
      if (!isSafeName(collection)) return;
      const parent = this.getOrInitResult(parentKey);
      if (!parent[collection] || !Array.isArray(parent[collection])) {
        parent[collection] = [];
      }
    },
    childObject: (parentKey: string, name: string, collection: string) => {
      if (!isSafeName(collection)) return;
      this.childObjectQueue.push({ parentKey, name, collection });
    },
    field: (
      key: string,
      fieldName: string,
      fieldValue: string,
      dataType: FieldDataType,
    ) => {
      if (!isSafeName(fieldName)) return;
      const res = this.getOrInitResult(key);
      const decoded = decodeClingoValue(fieldValue);
      switch (dataType) {
        case 'shortText':
        case 'longText':
        case 'person':
        case 'date':
        case 'dateTime':
          res[fieldName] = decoded;
          break;
        case 'number':
          res[fieldName] = parseFloat(decoded);
          break;
        case 'integer':
          res[fieldName] = parseInt(decoded, 10);
          break;
        case 'boolean':
          res[fieldName] = fieldValue === 'true';
          break;
        case 'stringList':
          if (!res[fieldName] || !Array.isArray(res[fieldName])) {
            res[fieldName] = [];
          }
          (res[fieldName] as unknown[]).push(decoded);
          break;
      }
    },
    order: (
      level: string,
      collection: string,
      fieldIndex: string,
      field: string,
      direction: 'ASC' | 'DESC',
    ) => {
      const parsedLevel = parseInt(level, 10);
      const parsedFieldIndex = parseInt(fieldIndex, 10);
      this.orderQueue.push({
        level: parsedLevel,
        collection,
        fieldIndex: parsedFieldIndex,
        field,
        direction,
      });
    },
  };

  private getOrInitResult(key: string): BaseResult {
    let result = this.tempResults.get(key);
    if (!result) {
      result = { key };
      this.tempResults.set(key, result);
    }
    return result;
  }
  private sortByLevel(
    results: BaseResult[],
    level: number = 1,
    currentCollection?: string,
  ) {
    const levelOrders = this.orderQueue
      .filter(
        (order) =>
          order.level === level &&
          (currentCollection ? order.collection === currentCollection : true), // if no collection specified at top-level, take all
      )
      .sort((a, b) => a.fieldIndex - b.fieldIndex);

    // Apply sorting instructions for this level/collection if any
    if (levelOrders.length > 0) {
      results.sort((a, b) => {
        for (const { field, direction } of levelOrders) {
          const sortOrder = direction === 'ASC' ? -1 : 1;

          const firstValue = this.getComparableValue(a[field]);
          const secondValue = this.getComparableValue(b[field]);

          if (firstValue == null && secondValue == null) {
            continue; // both are null, move on to next field
          } else if (firstValue == null) {
            return sortOrder; // first is considered less
          } else if (secondValue == null) {
            return -sortOrder; // second is considered less
          }

          // Regular comparison
          if (firstValue < secondValue) return sortOrder;
          if (firstValue > secondValue) return -sortOrder;
          // if equal, try next field
        }
        // if all fields equal
        return 0;
      });
    }

    // Recursively sort all known child collections
    for (const result of results) {
      for (const childCollection of this.collections) {
        const childResults = result[childCollection];
        if (Array.isArray(childResults)) {
          this.sortByLevel(childResults, level + 1, childCollection);
        }
      }
    }
  }

  private getComparableValue(value: unknown) {
    if (value == null) {
      return null;
    }
    if (
      typeof value === 'object' &&
      'index' in value &&
      typeof value.index === 'number'
    ) {
      return value.index;
    }
    if (Array.isArray(value)) {
      const indeces: number[] = [];
      for (const item of value) {
        if (
          item != null &&
          typeof item === 'object' &&
          'index' in item &&
          typeof item.index === 'number'
        ) {
          indeces.push(item.index);
        }
      }
      return Math.min(...indeces);
    }
    return value;
  }

  private applyResultProcessing() {
    // Process results and parent-child relationships
    this.resultQueue.forEach(({ key }) => {
      const res = this.getOrInitResult(key);
      this.result.results.push(res); // Here we assume the query is correct and returns the data specified by the query
    });

    this.childResultQueue.forEach(({ parentKey, childKey, collection }) => {
      const parent = this.getOrInitResult(parentKey);
      const child = this.getOrInitResult(childKey);

      if (!parent[collection] || !Array.isArray(parent[collection])) {
        parent[collection] = [];
      }

      (parent[collection] as unknown[]).push(child);
    });

    this.childObjectQueue.forEach(({ parentKey, name, collection }) => {
      const parent = this.getOrInitResult(parentKey);
      const child = this.getOrInitResult(name);
      parent[collection] = child;
    });

    this.sortByLevel(this.result.results);
  }

  /**
   * This methods is responsible for converting clingo output to a parsed object
   * @param input clingo input to parse
   * @returns
   */
  public async parseInput(input: string): Promise<ParseResult<BaseResult>> {
    let position = 0;

    while (position < input.length) {
      const keywordMatch = this.findKeyword(input, position);

      if (!keywordMatch) {
        break;
      }

      const { keyword, endIndex } = keywordMatch;
      position = endIndex;

      const parsed = this.parseArguments(input, position);
      if (parsed) {
        // Apply the command handler with sanitized arguments. The exit code
        // handler checks the raw argument, as sanitizing drops the quotes.
        const args =
          keyword === 'exitCode'
            ? [input.slice(position, parsed.endPosition - 1)]
            : parsed.args;
        await this.commandHandlers[keyword](...args);
        position = parsed.endPosition; // move position after the argument closing parenthesis
      }
    }

    this.applyResultProcessing();
    const result: ParseResult<BaseResult> = this.exitCodes.length
      ? { ...this.result, exitCodes: this.exitCodes }
      : this.result;

    // Reset the parser state
    this.reset();

    return result;
  }

  /**
   * Finds the next keyword that starts a top-level atom of the output, from a
   * position at the top level. A keyword inside a string, inside the
   * arguments of another atom, or after a minus sign (classical negation) is
   * not an atom of its own, so it does not match.
   * @param input The output of the logic program
   * @param start A position at the top level, between atoms
   * @returns the keyword, its start, and the position after its "(", or null
   */
  private findKeyword(
    input: string,
    start: number,
  ): { keyword: string; startIndex: number; endIndex: number } | null {
    let insideQuote = false;
    let depth = 0;
    for (let i = start; i < input.length; i++) {
      const char = input[i];
      if (insideQuote) {
        if (char === '\\') {
          i++;
        } else if (char === '"') {
          insideQuote = false;
        }
        continue;
      }
      if (char === '"') {
        insideQuote = true;
      } else if (char === '(') {
        depth++;
      } else if (char === ')') {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && (i === 0 || /\s/.test(input[i - 1]))) {
        const keyword = this.keywords.find((name) =>
          input.startsWith(`${name}(`, i),
        );
        if (keyword) {
          return {
            keyword,
            startIndex: i,
            endIndex: i + keyword.length + 1,
          };
        }
      }
    }
    return null;
  }

  /**
   * This method is a custom parser, which takes in the whole clingo output and parses the arguments.
   * Note: Do not decode in this function. It will be handled on a higher level.
   * As long as this function returns valid clingo, it has done it's responsibility
   * @param input Clingo output
   * @param position Position of the command being parsed inside the string
   * @returns
   */
  private parseArguments(
    input: string,
    position: number,
  ): { args: string[]; endPosition: number } | null {
    let currentArg = '';
    const args: string[] = [];
    let insideQuote = false;

    // calculates how deep into parenthesis we are
    let insideParanthesis = 0;

    for (let i = position; i < input.length; i++) {
      const char = input[i];

      if (char === '"') {
        // A quote is escaped after an odd number of backslashes: in "a\\",
        // the backslash is escaped and the quote ends the string.
        let backslashes = 0;
        while (input[i - 1 - backslashes] === '\\') backslashes++;
        if (backslashes % 2 === 1) {
          currentArg += '"';
          continue;
        }
        if (!insideQuote && insideParanthesis === 0) {
          // We can ignore the chars, which are before a quoted string
          currentArg = '';
        }
        insideQuote = !insideQuote; // Toggle inside/outside quotes
        continue;
      }

      if (char === ',' && !insideQuote) {
        if (insideParanthesis > 0) {
          currentArg += char;
          continue;
        }
        args.push(currentArg);
        currentArg = '';
        insideParanthesis = 0;
        continue;
      }
      if (char === '(' && !insideQuote) {
        if (insideParanthesis === 0) {
          currentArg = '';
        }
        insideParanthesis++;
      }

      if (char === ')' && !insideQuote) {
        if (insideParanthesis-- !== 0) {
          currentArg += char;
          continue;
        }
        args.push(currentArg);
        return {
          args,
          endPosition: i + 1,
        };
      }

      currentArg += char;
    }

    return null; // No valid arguments found
  }
}

export default ClingoParser;
