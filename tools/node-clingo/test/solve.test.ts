// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { ClingoContext, clearCache } from '../lib/index.js';

describe('Clingo solver', () => {
  const ctx = new ClingoContext();

  afterEach(() => {
    ctx.removeAllPrograms();
  });

  it('should solve a simple logic program', async () => {
    const program = 'a. b. c(1). c(2).';
    const result = await ctx.solve(program);

    expect(result).toBeDefined();
    expect(result.answers).toBeInstanceOf(Array);
    expect(result.answers.length).toBeGreaterThan(0);
    expect(result.stats).toBeDefined();
  });
  // TODO: could consider c++ tests so that we can test the cache directly
  it('should return stats object', async () => {
    const program = 'a. b. c(1). c(3).';
    const result = await ctx.solve(program);
    const result2 = await ctx.solve(program);

    expect(result.stats).toBeDefined();
    expect(result.stats.glue).toBeGreaterThanOrEqual(0);
    expect(result.stats.add).toBeGreaterThanOrEqual(0);
    expect(result.stats.ground).toBeGreaterThanOrEqual(0);
    expect(result.stats.solve).toBeGreaterThanOrEqual(0);
    // First solve does not hit cache
    expect(result.stats.cacheHit).toBe(false);

    // second solve uses cache
    expect(result2.stats).toBeDefined();
    expect(result2.stats.cacheHit).toBe(true);

    expect(result2.stats.glue).toBeGreaterThanOrEqual(0);
    expect(result2.stats.add).toBe(0);
    expect(result2.stats.ground).toBe(0);
    expect(result2.stats.solve).toBe(0);
  });

  it('should clear cache and force re-solve', async () => {
    const program = 'a. b. c(1). c(4).';
    const result1 = await ctx.solve(program);
    expect(result1.stats.cacheHit).toBe(false);

    // Second solve should hit cache
    const result2 = await ctx.solve(program);
    expect(result2.stats.cacheHit).toBe(true);

    // Clear cache
    clearCache();

    // Third solve should miss cache after clear
    const result3 = await ctx.solve(program);
    expect(result3.stats.cacheHit).toBe(false);
  });

  it('should reuse default base program across multiple solves', async () => {
    // Set base program once
    const baseProgram = 'common(value).';
    ctx.setProgram('base', baseProgram);

    // First solve
    const result1 = await ctx.solve('a.', ['base']);
    expect(result1.answers[0]).toContain('common(value)');
    expect(result1.answers[0]).toContain('a');

    // Second solve with different program
    const result2 = await ctx.solve('b.', ['base']);
    expect(result2.answers[0]).toContain('common(value)');
    expect(result2.answers[0]).toContain('b');

    // Third solve with different program
    const result3 = await ctx.solve('c.', ['base']);
    expect(result3.answers[0]).toContain('common(value)');
    expect(result3.answers[0]).toContain('c');
  });

  describe('Named base programs', () => {
    it('should use a specified named base program', async () => {
      ctx.setProgram('query', 'type(query).');
      ctx.setProgram('graph', 'type(graph).');

      // Use query base program
      const result1 = await ctx.solve('valid :- type(query).', ['query']);
      expect(result1.answers[0]).toContain('valid');
      expect(result1.answers[0]).toContain('type(query)');
      expect(result1.answers[0]).not.toContain('type(graph)');

      // Use graph base program
      const result2 = await ctx.solve('valid :- type(graph).', ['graph']);
      expect(result2.answers[0]).toContain('valid');
      expect(result2.answers[0]).toContain('type(graph)');
      expect(result2.answers[0]).not.toContain('type(query)');
    });

    it('should work with category ids', async () => {
      ctx.setProgram('query', 'type(query).', ['ref']);
      const result1 = await ctx.solve('valid :- type(query).', ['ref']);
      expect(result1.answers[0]).toContain('valid');
      expect(result1.answers[0]).toContain('type(query)');
    });

    it('should work with multiple refs', async () => {
      ctx.setProgram('query', 'type(query).', ['ref']);
      ctx.setProgram('graph', 'type(graph).', ['ref']);
      ctx.setProgram('base', 'base(base).', ['ref']);
      const result1 = await ctx.solve('valid :- type(query), base(base).', [
        'ref',
      ]);
      expect(result1.answers[0]).toContain('valid');
      expect(result1.answers[0]).toContain('type(query)');
      expect(result1.answers[0]).toContain('base(base)');
    });

    it('should combine multiple base programs', async () => {
      ctx.setProgram('colors', 'color(red).');
      ctx.setProgram('shapes', 'shape(circle).');
      ctx.setProgram('sizes', 'size(large).');

      // Combine multiple base programs
      const result = await ctx.solve('valid :- color(X), shape(Y), size(Z).', [
        'colors',
        'shapes',
        'sizes',
      ]);

      expect(result.answers[0]).toContain('valid');
      expect(result.answers[0]).toContain('color(red)');
      expect(result.answers[0]).toContain('shape(circle)');
      expect(result.answers[0]).toContain('size(large)');
    });

    it('should handle non-existent base program gracefully', async () => {
      // Solve with non-existent base program
      const result = await ctx.solve('a.', ['non_existent']);

      // Should still solve normally
      expect(result.answers[0]).toBe('a');
    });
  });
  it('should handle errors', async () => {
    await expect(
      ctx.solve('not a program', ['non_existent']),
    ).rejects.toThrow();
  });
  it('should include errors and warnings in the result', async () => {
    try {
      await ctx.solve('causes syn t4x error,');
      expect.fail('Expected solve to throw an error');
    } catch (error: unknown) {
      expect(error).toBeDefined();

      if (
        error &&
        typeof error === 'object' &&
        'message' in error &&
        'details' in error
      ) {
        const clingoError = error as {
          message: string;
          details: { errors: string[]; warnings: string[] };
        };
        expect(clingoError.message).toContain('Parsing failed');

        // Verify the error has details with errors and warnings
        expect(clingoError.details).toBeDefined();
        expect(clingoError.details.errors).toBeInstanceOf(Array);
        expect(clingoError.details.warnings).toBeInstanceOf(Array);

        // Verify there's at least one error (syntax error)
        expect(clingoError.details.errors.length).toBeGreaterThan(0);
        expect(clingoError.details.errors[0]).toContain('syntax error');
        expect(clingoError.details.errors[0]).toContain('unexpected');
      } else {
        throw new Error('Error does not have expected structure', {
          cause: error,
        });
      }
    }
  });

  it('does not read files named by #include', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'clingo-')), 'secret.lp');
    writeFileSync(file, 'secret(42).');
    ctx.setProgram('includer', `#include ${JSON.stringify(file)}.`, [
      'includer',
    ]);

    await expect(
      ctx.solve('leaked(X) :- secret(X).', ['includer']),
    ).rejects.toMatchObject({
      details: {
        errors: [expect.stringContaining('file includes are disabled')],
      },
    });
  });

  it('reports the program key when stored content fails to parse', async () => {
    // Content that fails to parse is stored without an AST. solve() then
    // re-parses the raw text with its logger attached, which is where the
    // failing program's key becomes available for the error.
    ctx.setProgram('malformed', 'fact(1', ['broken']);

    try {
      await ctx.solve('result(X) :- fact(X).', ['broken']);
      expect.fail('Expected solve to throw an error');
    } catch (error: unknown) {
      const clingoError = error as {
        details: { errors: string[]; program?: string };
      };
      expect(clingoError.details.program).toBe('malformed');
      expect(clingoError.details.errors.join('\n')).toContain('syntax error');
    }
  });

  describe('setProgram on an existing key', () => {
    it('applies new content under an existing key', async () => {
      ctx.setProgram('p', 'fact(1).', ['cat']);
      await ctx.solve('out(X) :- fact(X).', ['cat']);

      ctx.setProgram('p', 'fact(2).', ['cat']);
      const result = await ctx.solve('out(X) :- fact(X).', ['cat']);

      expect(result.answers[0]).toContain('out(2)');
      expect(result.answers[0]).not.toContain('out(1)');
    });

    it('applies new categories when content is unchanged', async () => {
      ctx.setProgram('p', 'fact(1).', ['before']);
      // Re-set identically first, so the skipped path is exercised before the
      // category move that must still take effect.
      ctx.setProgram('p', 'fact(1).', ['before']);
      ctx.setProgram('p', 'fact(1).', ['after']);

      expect(ctx.buildProgram('', ['before'])).not.toContain('fact(1).');
      expect(ctx.buildProgram('', ['after'])).toContain('fact(1).');

      const result = await ctx.solve('out(X) :- fact(X).', ['after']);
      expect(result.answers[0]).toContain('out(1)');
    });
  });

  describe('Time of a solve', () => {
    // A date of the local time zone, as @today writes it.
    const localDate = (date: Date) =>
      [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, '0'),
        String(date.getDate()).padStart(2, '0'),
      ].join('-');

    it('gives today as the date of the given time', async () => {
      const now = new Date(2026, 0, 15, 12);
      const result = await ctx.solve('day(@today()).', [], { now });
      expect(result.answers[0]).toBe('day("2026-01-15")');
    });

    it('counts days since a date up to the given time', async () => {
      const now = new Date('2026-01-15T12:00:00Z');
      const result = await ctx.solve('days(@daysSince("2026-01-10")).', [], {
        now,
      });
      expect(result.answers[0]).toBe('days(5)');
    });

    it('uses the clock without a given time', async () => {
      const before = localDate(new Date());
      const result = await ctx.solve('day(@today()). clock.');
      const after = localDate(new Date());
      expect([`day("${before}")`, `day("${after}")`]).toContain(
        result.answers[0].split('\n').find((atom) => atom.startsWith('day')),
      );
    });

    it('caches a result for the time it was given only', async () => {
      const program = 'days(@daysSince("2026-01-10")). cached.';
      const first = new Date('2026-01-15T12:00:00Z');
      const second = new Date('2026-01-16T12:00:00Z');

      const fresh = await ctx.solve(program, [], { now: first });
      const again = await ctx.solve(program, [], { now: first });
      const later = await ctx.solve(program, [], { now: second });

      expect(fresh.stats.cacheHit).toBe(false);
      expect(again.stats.cacheHit).toBe(true);
      expect(again.answers).toEqual(fresh.answers);
      expect(later.stats.cacheHit).toBe(false);
      expect(later.answers[0]).toContain('days(6)');
    });

    it('shares a result that does not use the time across times', async () => {
      const program = 'timeless(1). shared.';

      const clock = await ctx.solve(program);
      const first = await ctx.solve(program, [], {
        now: new Date('2026-01-15T12:00:00Z'),
      });
      const second = await ctx.solve(program, [], {
        now: new Date('2026-01-16T12:00:00Z'),
      });

      expect(clock.stats.cacheHit).toBe(false);
      expect(first.stats.cacheHit).toBe(true);
      expect(second.stats.cacheHit).toBe(true);
      expect(second.answers).toEqual(clock.answers);
    });

    it('keeps results of the clock and of a given time apart', async () => {
      const program = 'day(@today()). apart.';
      const now = new Date(2020, 5, 1, 12);

      const clock = await ctx.solve(program);
      const given = await ctx.solve(program, [], { now });
      const clockAgain = await ctx.solve(program);

      expect(given.stats.cacheHit).toBe(false);
      expect(given.answers[0]).toContain('day("2020-06-01")');
      expect(clockAgain.stats.cacheHit).toBe(true);
      expect(clockAgain.answers).toEqual(clock.answers);
    });

    // UTC+14, UTC and UTC-11. All rows solve one program, so a time or a date
    // left out of the cache key gives the date of an earlier row.
    it.each([
      ['2026-01-15T23:30:00Z', 'Pacific/Kiritimati', '2026-01-16'],
      ['2026-01-15T23:30:00Z', 'UTC', '2026-01-15'],
      ['2026-01-15T23:30:00Z', 'Pacific/Pago_Pago', '2026-01-15'],
      ['2026-01-15T10:30:00Z', 'Pacific/Kiritimati', '2026-01-16'],
      ['2026-01-15T10:30:00Z', 'UTC', '2026-01-15'],
      ['2026-01-15T10:30:00Z', 'Pacific/Pago_Pago', '2026-01-14'],
    ])('gives today at %s in %s as %s', async (time, timeZone, expected) => {
      const result = await ctx.solve('day(@today()). zoned.', [], {
        now: new Date(time),
        timeZone,
      });

      expect(result.answers[0]).toContain(`day("${expected}")`);
    });

    it('refuses a time zone it does not know or without a time', async () => {
      const now = new Date('2026-01-15T10:30:00Z');
      await expect(
        ctx.solve('day(@today()).', [], { now, timeZone: 'Nowhere/Atlantis' }),
      ).rejects.toThrow(RangeError);
      await expect(
        ctx.solve('day(@today()).', [], { timeZone: 'UTC' }),
      ).rejects.toThrow(TypeError);
    });

    it('expires a result of the clock when a count of days since changes', async () => {
      // A whole second about a second ahead. A day before it, the count of
      // days since goes from 0 to 1 then; a day after it, from -1 to 0.
      const changesAt = Math.ceil(Date.now() / 1000) * 1000 + 1000;
      const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);
      const rows = [
        { since: iso(changesAt - 86_400_000), before: 0, after: 1 },
        { since: iso(changesAt + 86_400_000), before: -1, after: 0 },
      ].map((row) => ({
        ...row,
        program: `days(@daysSince("${row.since}")). expires.`,
      }));

      const before = [];
      for (const { program } of rows) {
        before.push(await ctx.solve(program));
      }
      await new Promise((resolve) =>
        setTimeout(resolve, changesAt - Date.now() + 50),
      );
      for (const [i, row] of rows.entries()) {
        const after = await ctx.solve(row.program);
        expect(before[i].answers[0]).toContain(`days(${row.before})`);
        expect(after.stats.cacheHit).toBe(false);
        expect(after.answers[0]).toContain(`days(${row.after})`);
      }
    });
  });

  describe('Resource parsing functions', () => {
    beforeEach(() => {
      // Set up a base program that shows common result predicates
      const showResultsProgram = `
        #show result/1.
        #show result1/1.
        #show result2/1.
        #show result3/1.
      `;
      ctx.setProgram('show_results', showResultsProgram);
    });
    it('should extract prefix from valid resource names', async () => {
      const program = `
        result(@resourcePrefix("base/fieldTypes/owner")).
        result2(@resourcePrefix("local/cardTypes/task")).
        result3(@resourcePrefix("system/workflows/review")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result("base")');
      expect(result.answers[0]).toContain('result2("local")');
      expect(result.answers[0]).toContain('result3("system")');
    });

    it('should extract type from valid resource names', async () => {
      const program = `
        result(@resourceType("base/fieldTypes/owner")).
        result2(@resourceType("local/cardTypes/task")).
        result3(@resourceType("system/workflows/review")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result("fieldTypes")');
      expect(result.answers[0]).toContain('result2("cardTypes")');
      expect(result.answers[0]).toContain('result3("workflows")');
    });

    it('should extract identifier from valid resource names', async () => {
      const program = `
        result(@resourceIdentifier("base/fieldTypes/owner")).
        result2(@resourceIdentifier("local/cardTypes/task")).
        result3(@resourceIdentifier("system/workflows/review")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result("owner")');
      expect(result.answers[0]).toContain('result2("task")');
      expect(result.answers[0]).toContain('result3("review")');
    });

    it('should return empty string for invalid resource names with no slashes', async () => {
      const program = `
        result1(@resourcePrefix("invalidname")).
        result2(@resourceType("invalidname")).
        result3(@resourceIdentifier("invalidname")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("")');
      expect(result.answers[0]).toContain('result2("")');
      expect(result.answers[0]).toContain('result3("")');
    });

    it('should return empty string for invalid resource names with only one slash', async () => {
      const program = `
        result1(@resourcePrefix("base/owner")).
        result2(@resourceType("base/owner")).
        result3(@resourceIdentifier("base/owner")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("")');
      expect(result.answers[0]).toContain('result2("")');
      expect(result.answers[0]).toContain('result3("")');
    });

    it('should return empty string for invalid resource names with too many slashes', async () => {
      const program = `
        result1(@resourcePrefix("base/fieldTypes/owner/extra")).
        result2(@resourceType("base/fieldTypes/owner/extra")).
        result3(@resourceIdentifier("base/fieldTypes/owner/extra")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("")');
      expect(result.answers[0]).toContain('result2("")');
      expect(result.answers[0]).toContain('result3("")');
    });

    it('should return empty string for empty input', async () => {
      const program = `
        result1(@resourcePrefix("")).
        result2(@resourceType("")).
        result3(@resourceIdentifier("")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("")');
      expect(result.answers[0]).toContain('result2("")');
      expect(result.answers[0]).toContain('result3("")');
    });

    it('should return empty string for non-string inputs', async () => {
      const program = `
        result1(@resourcePrefix(123)).
        result2(@resourceType(456)).
        result3(@resourceIdentifier(789)).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("")');
      expect(result.answers[0]).toContain('result2("")');
      expect(result.answers[0]).toContain('result3("")');
    });

    it('should handle edge cases with special characters', async () => {
      const program = `
        result1(@resourcePrefix("base-123/field_types/owner-name")).
        result2(@resourceType("base-123/field_types/owner-name")).
        result3(@resourceIdentifier("base-123/field_types/owner-name")).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("base-123")');
      expect(result.answers[0]).toContain('result2("field_types")');
      expect(result.answers[0]).toContain('result3("owner-name")');
    });

    it('should work in combination with other functions', async () => {
      const program = `
        resource("base/fieldTypes/owner").
        result1(@resourcePrefix(R)) :- resource(R).
        result2(@concatenate(@resourcePrefix("base/fieldTypes/owner"), "/", @resourceType("base/fieldTypes/owner"))).
      `;
      const result = await ctx.solve(program, ['show_results']);

      expect(result.answers[0]).toContain('result1("base")');
      expect(result.answers[0]).toContain('result2("base/fieldTypes")');
    });
  });

  describe('Single program removal', () => {
    it('should remove a specific program by key', async () => {
      // Set up programs
      ctx.setProgram('remove_me', 'fact(remove).', ['test']);
      ctx.setProgram('keep_me', 'fact(keep).', ['test']);

      // Verify both programs work initially
      const initialResult = await ctx.solve(
        'test :- fact(remove), fact(keep).',
        ['remove_me', 'keep_me'],
      );
      expect(initialResult.answers[0]).toContain('test');

      // Remove one program
      const removed = ctx.removeProgram('remove_me');
      expect(removed).toBe(true);

      // Verify the kept program still works
      const afterRemoval = await ctx.solve('test :- fact(keep).', ['keep_me']);
      expect(afterRemoval.answers[0]).toContain('test');
      expect(afterRemoval.answers[0]).toContain('fact(keep)');

      // Verify the removed program is no longer available
      const withoutRemoved = await ctx.solve('a.', ['remove_me']);
      expect(withoutRemoved.answers[0]).toBe('a'); // Only main program result
    });

    it('should handle removing non-existent program gracefully', async () => {
      // Set up one program
      ctx.setProgram('exists', 'fact(exists).', []);

      // Try to remove non-existent program (should not throw)
      const removed = ctx.removeProgram('does_not_exist');
      expect(removed).toBe(false);

      // Existing program should still be there
      const result = await ctx.solve('test :- fact(exists).', ['exists']);
      expect(result.answers[0]).toContain('test');
    });

    it('should handle removing from empty program store', () => {
      // No programs set up, try to remove something
      const removed = ctx.removeProgram('anything');
      expect(removed).toBe(false);
    });

    it('should remove program with specific key while keeping others with same categories', async () => {
      // Set up programs with same categories but different keys
      ctx.setProgram('base1', 'type(base1).', ['common']);
      ctx.setProgram('base2', 'type(base2).', ['common']);
      ctx.setProgram('base3', 'type(base3).', ['common']);

      // Remove specific program
      const removed = ctx.removeProgram('base2');
      expect(removed).toBe(true);

      // Other programs with same category should still work
      const result = await ctx.solve('test :- type(base1), type(base3).', [
        'common',
      ]);
      expect(result.answers[0]).toContain('test');
      expect(result.answers[0]).toContain('type(base1)');
      expect(result.answers[0]).toContain('type(base3)');
      expect(result.answers[0]).not.toContain('type(base2)');
    });

    it('should work with programs that have no categories', async () => {
      ctx.setProgram('no_categories', 'fact(no_categories).', []);
      ctx.setProgram('with_categories', 'fact(with_categories).', ['category']);

      // Remove the program without categories
      const removed = ctx.removeProgram('no_categories');
      expect(removed).toBe(true);

      // Program with categories should still work
      const result = await ctx.solve('test :- fact(with_categories).', [
        'with_categories',
      ]);
      expect(result.answers[0]).toContain('test');

      // Program without categories should be gone
      const result2 = await ctx.solve('a.', ['no_categories']);
      expect(result2.answers[0]).toBe('a');
    });

    it('should return correct boolean values for removal attempts', () => {
      ctx.setProgram('exists', 'fact(exists).', []);

      // First removal should return true
      const firstRemove = ctx.removeProgram('exists');
      expect(firstRemove).toBe(true);

      // Second removal of same program should return false
      const secondRemove = ctx.removeProgram('exists');
      expect(secondRemove).toBe(false);

      // Removing non-existent program should return false
      const nonExistentRemove = ctx.removeProgram('never_existed');
      expect(nonExistentRemove).toBe(false);
    });
  });

  describe('Remove all programs', () => {
    it('should remove all stored programs', async () => {
      // Set up multiple programs with different configurations
      ctx.setProgram('program1', 'fact(1).', ['flag1']);
      ctx.setProgram('program2', 'fact(2).', ['flag2', 'flag3']);
      ctx.setProgram('program3', 'fact(3).', []);
      ctx.setProgram('program4', 'fact(4).', ['flag1', 'flag4']);

      // Verify programs work initially
      const initialResult = await ctx.solve('test :- fact(1).', ['program1']);
      expect(initialResult.answers[0]).toContain('test');

      // Remove all programs
      ctx.removeAllPrograms();

      // All programs should be gone - solve should work with empty refs
      const afterClear1 = await ctx.solve('a.', ['program1']);
      expect(afterClear1.answers[0]).toBe('a');

      const afterClear2 = await ctx.solve('b.', ['flag1']);
      expect(afterClear2.answers[0]).toBe('b');

      const afterClear3 = await ctx.solve('c.', ['program3']);
      expect(afterClear3.answers[0]).toBe('c');
    });

    it('should work when no programs are stored', () => {
      // Call removeAllPrograms when no programs exist
      ctx.removeAllPrograms();
    });

    it('should return true indicating successful operation', () => {
      ctx.setProgram('test', 'fact(test).', []);
      ctx.removeAllPrograms();
    });

    it('should be safe to call multiple times', () => {
      ctx.setProgram('test', 'fact(test).', []);

      // Call multiple times
      ctx.removeAllPrograms();
      ctx.removeAllPrograms();
      ctx.removeAllPrograms();
    });
  });

  describe('buildProgram function', () => {
    it('should return just the main program when no base programs are specified', () => {
      const mainProgram = 'a. b. c(1).';
      const result = ctx.buildProgram(mainProgram);

      expect(result).toContain('% Main program');
      expect(result).toContain(mainProgram);
      expect(result).not.toContain('% Program:');
    });

    it('should combine main program with a single base program', () => {
      ctx.setProgram('base', 'base_fact(value).');

      const mainProgram = 'main_fact.';
      const result = ctx.buildProgram(mainProgram, ['base']);

      expect(result).toContain('% Program: base');
      expect(result).toContain('base_fact(value).');
      expect(result).toContain('% Main program');
      expect(result).toContain('main_fact.');

      // Base program should come before main program
      const baseIndex = result.indexOf('base_fact(value)');
      const mainIndex = result.indexOf('main_fact.');
      expect(baseIndex).toBeLessThan(mainIndex);
    });

    it('should combine main program with multiple base programs', () => {
      ctx.setProgram('colors', 'color(red). color(blue).');
      ctx.setProgram('shapes', 'shape(circle). shape(square).');
      ctx.setProgram('sizes', 'size(small). size(large).');

      const mainProgram = 'valid :- color(X), shape(Y), size(Z).';
      const result = ctx.buildProgram(mainProgram, [
        'colors',
        'shapes',
        'sizes',
      ]);

      expect(result).toContain('% Program: colors');
      expect(result).toContain('color(red). color(blue).');
      expect(result).toContain('% Program: shapes');
      expect(result).toContain('shape(circle). shape(square).');
      expect(result).toContain('% Program: sizes');
      expect(result).toContain('size(small). size(large).');
      expect(result).toContain('% Main program');
      expect(result).toContain(mainProgram);
    });

    it('should work with category-based program inclusion', () => {
      ctx.setProgram('query_rules', 'type(query).', ['query']);
      ctx.setProgram('graph_rules', 'type(graph).', ['query']);
      ctx.setProgram('base_rules', 'base(fact).', ['base']);

      const mainProgram = 'valid :- type(X), base(Y).';
      const result = ctx.buildProgram(mainProgram, ['query']);

      expect(result).toContain('% Program: query_rules');
      expect(result).toContain('type(query).');
      expect(result).toContain('% Program: graph_rules');
      expect(result).toContain('type(graph).');
      expect(result).toContain('% Main program');
      expect(result).toContain(mainProgram);
      expect(result).not.toContain('base(fact).');
    });

    it('should prevent duplicate programs when using mixed refs and categories', () => {
      ctx.setProgram('common', 'common(value).', ['shared']);
      ctx.setProgram('specific', 'specific(value).', ['shared']);

      const mainProgram = 'test.';
      const result = ctx.buildProgram(mainProgram, ['common', 'shared']);

      // 'common' should appear only once, even though it matches both direct ref and category
      const commonMatches = (result.match(/common\(value\)/g) || []).length;
      expect(commonMatches).toBe(1);

      // 'specific' should appear once from category match
      expect(result).toContain('specific(value)');
    });

    it('should handle non-existent program references gracefully', () => {
      ctx.setProgram('exists', 'exists(fact).');

      const mainProgram = 'main.';
      const result = ctx.buildProgram(mainProgram, [
        'exists',
        'non_existent',
        'also_missing',
      ]);

      expect(result).toContain('% Program: exists');
      expect(result).toContain('exists(fact).');
      expect(result).toContain('% Main program');
      expect(result).toContain('main.');
      // Non-existent programs should not appear in output
      expect(result).not.toContain('non_existent');
      expect(result).not.toContain('also_missing');
    });

    it('should handle empty categories array', () => {
      ctx.setProgram('unused', 'unused(fact).');

      const mainProgram = 'only_main.';
      const result = ctx.buildProgram(mainProgram, []);

      expect(result).toContain('% Main program');
      expect(result).toContain('only_main.');
      expect(result).not.toContain('unused(fact)');
    });

    it('should handle programs with categories that have multiple programs', () => {
      ctx.setProgram('rule1', 'type(a).', ['group']);
      ctx.setProgram('rule2', 'type(b).', ['group']);
      ctx.setProgram('rule3', 'type(c).', ['group']);
      ctx.setProgram('other', 'other(fact).', ['different']);

      const mainProgram = 'collect :- type(X).';
      const result = ctx.buildProgram(mainProgram, ['group']);

      expect(result).toContain('% Program: rule1');
      expect(result).toContain('type(a).');
      expect(result).toContain('% Program: rule2');
      expect(result).toContain('type(b).');
      expect(result).toContain('% Program: rule3');
      expect(result).toContain('type(c).');
      expect(result).not.toContain('other(fact)');
    });

    it('should throw TypeError for invalid arguments', () => {
      // @ts-expect-error Testing invalid argument type
      expect(() => ctx.buildProgram('test', 'not_an_array')).toThrow(
        'Second argument must be an array of strings (refs)',
      );
      expect(() =>
        // @ts-expect-error Testing invalid argument type
        ctx.buildProgram('test', ['valid', 123, 'also_valid']),
      ).toThrow('All refs must be strings');
    });
  });
});
