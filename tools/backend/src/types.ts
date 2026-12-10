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
 * User roles, as an identity provider gives them. What a role may do is the
 * host's policy's to say; the mock users' are MOCK_ROLE_GRANTS (auth/mock.ts).
 */
export enum UserRole {
  Admin = 'admin',
  Editor = 'editor',
  Reader = 'reader',
  Connector = 'connector',
}

/**
 * User information returned by the /me endpoint
 */
export interface UserInfo {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

/**
 * Extended app variables including authentication info
 */
export interface AppVars {
  tree?: TreeOptions;
  user?: UserInfo;
}

export type AppContext = Context<{ Variables: AppVars }>;
