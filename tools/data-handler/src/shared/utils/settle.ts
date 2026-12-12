// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Like Promise.all, but settles only once every promise has. If any reject,
 * the rejection of the first of them in the list is thrown, after the others
 * have finished.
 *
 * Use it for parallel writes in an operation that can fail and roll back:
 * Promise.all rejects as soon as one write fails, so a sibling write can land
 * after the rollback has restored the files. The card tree scan uses it for its
 * reads too, because on Windows a file that is still open keeps its folder from
 * being removed. Other parallel reads can stay on Promise.all.
 * @param promises Operations to wait for.
 * @returns Their results, in order.
 */
export async function settleAll<T>(promises: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) {
    throw failed.reason;
  }
  return results.map((result) => (result as PromiseFulfilledResult<T>).value);
}
