// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

interface RawClingoResult {
  answers: string[];
  stats: {
    glue: number;
    add: number;
    ground: number;
    solve: number;
    cacheHit: boolean;
  };
}

interface NativeClingoContext {
  setProgram(key: string, program: string, categories: string[]): void;
  removeProgram(key: string): boolean;
  removeAllPrograms(): void;
  solve(
    program: string,
    categories: string[],
    now?: number,
    today?: string,
  ): Promise<RawClingoResult>;
  buildProgram(program: string, categories: string[]): string;
}

/**
 * Result of validating a logic program without solving it.
 */
export interface ClingoValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

interface NativeBinding {
  ClingoContext: new () => NativeClingoContext;
  clearCache(): void;
  validateProgram(program: string): ClingoValidationResult;
}

const require = createRequire(import.meta.url);
const pkgRoot = resolve(import.meta.dirname, '..');
const localBinary = resolve(pkgRoot, 'build', 'Release', 'node-clingo.node');

let nativeBinding: NativeBinding | undefined;

if (existsSync(localBinary)) {
  // Dev: a contributor ran `pnpm build:native` in-tree.
  nativeBinding = require(localBinary) as NativeBinding;
} else {
  // Published: exactly one optional dep resolves via os/cpu/libc filters.
  const candidates =
    process.platform === 'linux'
      ? [
          `@cyberismo/node-clingo-linux-${process.arch}-gnu`,
          `@cyberismo/node-clingo-linux-${process.arch}-musl`,
        ]
      : [`@cyberismo/node-clingo-${process.platform}-${process.arch}`];

  for (const name of candidates) {
    try {
      nativeBinding = require(name) as NativeBinding;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw e;
    }
  }

  if (!nativeBinding) {
    throw new Error(
      `@cyberismo/node-clingo: no prebuilt binary installed for ${process.platform}-${process.arch}.\n` +
        `Tried: ${candidates.join(', ')}.\n` +
        `If your package manager ran with --no-optional or --omit=optional, reinstall without it.\n` +
        `If your platform is not in the supported matrix, please open an issue at\n` +
        `  https://github.com/CyberismoCom/cyberismo/issues`,
    );
  }
}

/**
 * Clingo error class
 * @param message The error message
 * @param details The error details
 * @param details.errors The errors
 * @param details.warnings The warnings
 * @param details.program The program that caused the error if available (only syntax errors support this)
 */
export class ClingoError extends Error {
  constructor(
    message: string,
    public details: { errors: string[]; warnings: string[]; program?: string },
  ) {
    super(message);
  }
}

/**
 * Interface for Clingo solver result
 */
export interface ClingoResult {
  answers: string[];
  stats: {
    glue: number;
    add: number;
    ground: number;
    solve: number;
    cacheHit: boolean;
  };
}

/**
 * Options of a solve.
 */
export interface SolveOptions {
  /**
   * Time of the solve, which @today and @daysSince use; the time now when
   * unset. A solve given its time gives the same answers whenever it runs.
   */
  now?: Date;
  /**
   * IANA time zone in which @today gives the date of the solve; the time zone
   * of the process when unset. It needs `now`.
   */
  timeZone?: string;
}

/**
 * The date of a time in a time zone, as @today gives it.
 * @param time The time
 * @param timeZone IANA time zone
 * @returns the date as YYYY-MM-DD
 * @throws RangeError when the time zone is not known
 */
function dateIn(time: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(time);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/**
 * A Clingo solver instance with its own isolated program store.
 * The solve result cache is shared globally across all instances.
 */
export class ClingoContext {
  private _ctx: NativeClingoContext;

  constructor() {
    this._ctx = new nativeBinding!.ClingoContext();
  }

  /**
   * Stores or updates a named program with optional categories.
   */
  setProgram(key: string, program: string, categories?: string[]): void {
    this._ctx.setProgram(key, program, categories ?? []);
  }

  /**
   * Removes a stored program by key.
   * @returns true if the program was found and removed, false if it didn't exist
   */
  removeProgram(key: string): boolean {
    return this._ctx.removeProgram(key);
  }

  /**
   * Removes all stored programs.
   */
  removeAllPrograms(): void {
    this._ctx.removeAllPrograms();
  }

  /**
   * Gets the complete assembled logic program as a string without solving.
   */
  buildProgram(program: string, categories?: string[]): string {
    return this._ctx.buildProgram(program, categories ?? []);
  }

  /**
   * Solves a logic program.
   * @param program The logic program as a string
   * @param categories Optional array of program keys or categories to include
   * @param options Optional options of the solve
   * @returns Promise resolving to answers and execution stats
   */
  async solve(
    program: string,
    categories?: string[],
    options: SolveOptions = {},
  ): Promise<ClingoResult> {
    if (!program) {
      throw new Error('No program provided');
    }

    // The native code knows only the time zone of the process, so the date
    // in another one is worked out here.
    const { now, timeZone } = options;
    if (timeZone !== undefined && now === undefined) {
      throw new TypeError('A time zone of a solve needs its time');
    }
    const today =
      now && timeZone !== undefined ? dateIn(now, timeZone) : undefined;

    try {
      return await this._ctx.solve(
        program,
        categories ?? [],
        now?.getTime(),
        today,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        'details' in error &&
        typeof error.details === 'object' &&
        error.details !== null &&
        'errors' in error.details &&
        'warnings' in error.details
      ) {
        const {
          errors,
          warnings,
          program: prog,
        } = error.details as {
          errors: string[];
          warnings: string[];
          program?: string;
        };

        const errorMessage =
          error.message === 'parsing failed' || error.message === 'syntax error'
            ? `Parsing failed when processing program '${prog === '__program__' ? 'main program' : prog}' with errors: ${errors.join(', ')}`
            : error.message;

        throw new ClingoError(errorMessage, {
          errors,
          warnings,
          program: prog,
        });
      }
      throw error;
    }
  }
}

/**
 * Clears the shared solve result cache.
 */
export function clearCache(): void {
  nativeBinding!.clearCache();
}

/**
 * Validates a logic program without grounding or solving it.
 * Catches syntax errors and safety errors (e.g. unsafe variables).
 * Invalid input is reported in the result, not thrown.
 */
export function validateProgram(program: string): ClingoValidationResult {
  return nativeBinding!.validateProgram(program);
}

export default ClingoContext;
