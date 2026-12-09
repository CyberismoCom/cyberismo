// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createContext, useContext } from 'react';
import type { ProjectAction } from '@cyberismo/model';

/**
 * The action that writing the cards shown below needs: `cards.write` for
 * project cards. A template's cards define every card created from it, so
 * the template card editor provides `configuration.write`.
 */
export const CardWriteActionContext =
  createContext<ProjectAction>('cards.write');

/** The action that writing the cards being shown needs. */
export function useCardWriteAction(): ProjectAction {
  return useContext(CardWriteActionContext);
}
