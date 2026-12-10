// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Context } from 'hono';

export interface ResourceFileContentResponse {
  content: string;
}

export interface ResourceValidationResponse {
  errors: string[];
}

export interface TreeOptions {
  recursive?: boolean;
  cardKey?: string;
  /** Export the hidden cards too, marked as hidden. */
  includeHidden?: boolean;
}

/**
 * Who a request is from, as the auth provider says. What they may do is the
 * host's policy's to say; a provider may give its policy more to go by in
 * fields of its own.
 */
export interface UserInfo {
  id: string;
  email: string;
  name: string;
  /** A service account; its changes are recorded as a connector's. */
  kind?: 'connector';
}

/**
 * Extended app variables including authentication info
 */
export interface AppVars {
  /** Prefix of the project the request is for, set before it is opened. */
  project?: string;
  tree?: TreeOptions;
  user?: UserInfo;
}

export type AppContext = Context<{ Variables: AppVars }>;
