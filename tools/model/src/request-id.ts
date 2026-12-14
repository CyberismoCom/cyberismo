// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Crockford's base32: no I, L, O or U, so that an ID read aloud or copied
// by hand comes out the same.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The request ID of 8 random bytes: 8 characters of Crockford's base32
 * (40 bits), as `XXXX-XXXX`. The ID is that whole string, hyphen included,
 * in the logs and the `X-Request-Id` header alike, so an ID a user copies
 * is found by searching the logs for it.
 */
export function requestIdOf(randomBytes: Uint8Array): string {
  if (randomBytes.length !== 8) {
    throw new Error('A request ID takes 8 random bytes');
  }
  const chars = Array.from(randomBytes, (byte) => ALPHABET[byte & 31]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/**
 * The request ID `text` stands for, as `XXXX-XXXX`, or undefined when it is
 * not one. Takes it with or without the hyphen, in either case, and with
 * the letters Crockford's base32 reads as digits (O for 0, I and L for 1).
 */
export function parseRequestId(text: string): string | undefined {
  const chars = text
    .trim()
    .toUpperCase()
    .replace(/-/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (chars.length !== 8 || ![...chars].every((c) => ALPHABET.includes(c))) {
    return undefined;
  }
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
