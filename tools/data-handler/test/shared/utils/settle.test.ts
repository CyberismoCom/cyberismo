// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { settleAll } from '../../../src/shared/utils/settle.js';

const later = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe('settleAll', () => {
  it('returns the results in the order of the promises', async () => {
    expect(await settleAll([later(20, 'a'), later(0, 'b')])).toEqual([
      'a',
      'b',
    ]);
  });

  it('rejects only after the other promises have settled', async () => {
    let slowFinished = false;
    const slow = later(50, 'slow').then((value) => {
      slowFinished = true;
      return value;
    });

    await expect(
      settleAll([Promise.reject(new Error('failed')), slow]),
    ).rejects.toThrow('failed');
    expect(slowFinished).toBe(true);
  });

  it('throws the rejection of the first failed promise in the list', async () => {
    const second = Promise.reject(new Error('second'));
    const first = later(20, undefined).then(() => {
      throw new Error('first');
    });

    await expect(settleAll([first, second])).rejects.toThrow('first');
  });
});
