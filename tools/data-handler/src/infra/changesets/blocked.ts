// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { ChangeSetBlockedError } from '../../shared/exceptions/index.js';
import { tagMethod } from '../../shared/utils/method-tags.js';

/** Tag of a method that a changeset refuses; see methodTags(). */
export const BLOCKED = Symbol('blocked');

// Whether the instance works on a changeset's checkout.
function onChangeSet(instance: object): boolean {
  const { checkout } = instance as { checkout?: { changeSet?: unknown } };
  if (!checkout) {
    throw new Error('@notInChangeSet: the instance has no checkout');
  }
  return checkout.changeSet !== undefined;
}

/**
 * Refuses the method on a changeset: it throws ChangeSetBlockedError when
 * the instance's checkout is a changeset's, before anything else runs. Put
 * it above `@write`, so the refusal comes before the lock and the write's
 * record. The class must have a `checkout` property; without one, the
 * method throws.
 * @param operation Name of the operation, for the error.
 */
export function notInChangeSet<
  This extends object,
  Args extends unknown[],
  Return,
>(
  operation: string,
): (
  target: (this: This, ...args: Args) => Promise<Return>,
) => (this: This, ...args: Args) => Promise<Return> {
  return function (target) {
    const wrapper = async function (this: This, ...args: Args) {
      if (onChangeSet(this)) {
        throw new ChangeSetBlockedError(operation);
      }
      return target.call(this, ...args);
    };
    tagMethod(wrapper, target, BLOCKED);
    return wrapper;
  };
}
