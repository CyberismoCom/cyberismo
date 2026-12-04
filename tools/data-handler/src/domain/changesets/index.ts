// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The door of this domain: api/ imports it only through here. */

export { cardFileOf, type CardFile } from './card-paths.js';
export {
  Classifier,
  type ClassifyInput,
  type Failure,
  type OpStatus,
} from './classify.js';
export { closure, Dependencies } from './dependencies.js';
export { describeOp, opSummary } from './describe.js';
export {
  logicErrors,
  newLogicErrors,
  newPolicyFailures,
  newValidationErrors,
  policyFailures,
  validationErrors,
} from './gates.js';
export { OPS, type OpSpec } from './plan.js';
export {
  failureReason,
  failureText,
  replayNotices,
  transitionOf,
} from './replay.js';
export { cardSlot } from './slot-ids.js';
export { SlotReader } from './slots.js';
