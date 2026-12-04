// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The door of this domain: api/ imports it only through here. */

export { cardSnapshots } from './card-diff.js';
export {
  changeCounts,
  computeChangeList,
  type CardChangeCore,
  type ChangeListCore,
} from './change-list.js';
export { changeSummary, type ChangeSummary } from './change-summary.js';
export { Classifier, type OpStatus } from './classify.js';
export { opSummary } from './describe.js';
export {
  newLogicErrors,
  newPolicyFailures,
  newValidationErrors,
  policyFailures,
} from './gates.js';
export { OPS, type OpSpec } from './plan.js';
export {
  failureReason,
  failureText,
  missingOf,
  replayNotices,
  transitionOf,
} from './replay.js';
export {
  cardHistory,
  markFingerprint,
  reviewed,
  type Rebuilt,
} from './review.js';
export { planRevert, type RevertPlanned } from './revert-plan.js';
export { cardSlot } from './slot-ids.js';
export { SlotReader } from './slots.js';
