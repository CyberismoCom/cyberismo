// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The door of this domain: api/ imports it only through here. */

export {
  OPS,
  toJson,
  type OpOutcome,
  type OpPlan,
  type OpSpec,
} from './plan.js';
export {
  canonicalJson,
  cardSlot,
  linkSlot,
  resourceSlot,
  settingsSlot,
  templateCardsSlot,
  type CardPart,
} from './slot-ids.js';
