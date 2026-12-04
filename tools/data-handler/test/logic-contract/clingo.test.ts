// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { clingoLogicBackend } from '../../src/infra/logic/clingo-backend.js';
import { runAt } from '../../src/shared/utils/clock.js';

import { describeLogicBackendContract } from './contract.js';

// Clingo keeps what it is given; refusing would solve the whole project on
// every write.
describeLogicBackendContract(
  'clingo',
  () => clingoLogicBackend({ id: randomUUID(), label: 'contract' }),
  { refusesNonTotal: false },
);

describe('clingo date functions', () => {
  it('take the time the clock is frozen at', async () => {
    const backend = clingoLogicBackend({ id: randomUUID(), label: 'clock' });
    const query = 'day(@today()). days(@daysSince("2026-01-10")).';
    // Noon of the local time zone; a date without a time is UTC midnight.
    const at = new Date(2026, 0, 15, 12);
    const days = Math.floor((at.getTime() - Date.UTC(2026, 0, 10)) / 86400000);
    try {
      const { answers } = await runAt(at, () => backend.query(query));
      expect(answers[0].split('\n').sort()).toEqual([
        'day("2026-01-15")',
        `days(${days})`,
      ]);
      const outside = await backend.query(query);
      expect(outside.answers[0]).not.toContain('day("2026-01-15")');
    } finally {
      await backend.close();
    }
  });
});
