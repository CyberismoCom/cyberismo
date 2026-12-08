// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  defaultPolicy,
  withFreeze,
  type AccessPolicy,
} from '../../src/auth/policy.js';

/**
 * A host's freeze, as a host adds one: `defaultPolicy` wrapped with
 * `withFreeze`, and switches a test turns.
 */
export function hostFreeze(policy: AccessPolicy = defaultPolicy) {
  const frozen = { instance: false, projects: new Set<string>() };
  return {
    policy: withFreeze(policy, {
      instance: () => frozen.instance,
      project: (prefix) => frozen.instance || frozen.projects.has(prefix),
    }),
    /** Makes the whole instance read-only. */
    freezeInstance() {
      frozen.instance = true;
    },
    /** Makes the project `prefix` read-only. */
    freezeProject(prefix: string) {
      frozen.projects.add(prefix);
    },
    /** Lifts every freeze. */
    thaw() {
      frozen.instance = false;
      frozen.projects.clear();
    },
  };
}
