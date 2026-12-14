// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { parseRequestId, requestIdOf } from '../src/request-id.js';

describe('requestIdOf', () => {
  it('spells each byte in Crockford base32, hyphenated in the middle', () => {
    expect(requestIdOf(new Uint8Array([0, 1, 10, 17, 18, 20, 21, 27]))).toBe(
      '01AH-JMNV',
    );
    // Only the low 5 bits of a byte count.
    expect(requestIdOf(new Uint8Array([31, 32, 63, 255, 0, 0, 0, 0]))).toBe(
      'Z0ZZ-0000',
    );
  });

  it('takes 8 bytes only', () => {
    expect(() => requestIdOf(new Uint8Array(5))).toThrow();
  });

  it('reads back as itself', () => {
    const id = requestIdOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(parseRequestId(id)).toBe(id);
  });
});

describe('parseRequestId', () => {
  it.each(['7F3K-92QD', '7F3K92QD', '7f3k-92qd', ' 7f3k92qd\n'])(
    'reads %j as 7F3K-92QD',
    (text) => {
      expect(parseRequestId(text)).toBe('7F3K-92QD');
    },
  );

  it('reads the letters that look like digits as the digits', () => {
    expect(parseRequestId('7F3K-O2iL')).toBe('7F3K-0211');
  });

  it.each(['', '7F3K-92Q', '7F3K-92QDX', '7F3K-92QU', 'not an id'])(
    'refuses %j',
    (text) => {
      expect(parseRequestId(text)).toBeUndefined();
    },
  );
});
