// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { copyContent, setContent } from './content.js';
import { create } from './create.js';
import type { EffectKind } from './define.js';
import { addFieldValue, removeFieldValue } from './fieldValue.js';
import { addLabel, removeLabel } from './label.js';
import { addLink, removeLink } from './link.js';
import { move } from './move.js';
import { rank, rankFirst } from './rank.js';
import { setField } from './setField.js';
import { transition } from './transition.js';

/** Every kind of effect an action program may derive. */
export const EFFECTS: readonly EffectKind[] = [
  create,
  setField,
  addFieldValue,
  removeFieldValue,
  setContent,
  copyContent,
  addLabel,
  removeLabel,
  transition,
  addLink,
  removeLink,
  move,
  rank,
  rankFirst,
];
