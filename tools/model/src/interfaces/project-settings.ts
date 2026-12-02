// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';

/**
 * Project prefix: 3–10 lowercase letters (`projectPrefix` in
 * `cardsConfigSchema.json`). A module's name is its prefix, and it is used
 * as a folder name, so the rule also keeps it a single path segment.
 */
export const projectPrefixSchema = z
  .string()
  .regex(/^[a-z]+$/, 'must be lowercase letters a-z')
  .min(3)
  .max(10);

// Credentials for a private module; held in memory, never stored.
const credentialsSchema = z.object({
  username: z.string().optional(),
  token: z.string().optional(),
});

const moduleSettingShape = {
  name: projectPrefixSchema,
  location: z.string(),
  private: z.boolean().optional(),
  credentials: credentialsSchema.optional(),
  version: z.string().optional(),
};

const hubSettingShape = {
  location: z.string(),
  description: z.string().optional(),
  displayName: z.string().optional(),
};

// Fields older configs may lack get defaults.
const projectSettingsShape = <M extends z.ZodType, H extends z.ZodType>(
  module: M,
  hub: H,
) => ({
  schemaVersion: z.number().optional(),
  cardKeyPrefix: projectPrefixSchema,
  name: z.string().min(1),
  category: z.string().optional(),
  description: z.string().default(''),
  version: z.string().optional(),
  modules: z.array(module).default([]),
  hubs: z.array(hub).default([]),
});

/** Module configuration. Unknown keys (e.g. a legacy `branch`) are kept. */
export const moduleSettingSchema = z.looseObject(moduleSettingShape);

/** Hub configuration. Unknown keys are kept. */
export const hubSettingSchema = z.looseObject(hubSettingShape);

/**
 * Project's settings (= `cardsConfig.json`). Unknown keys, e.g. from another
 * schema version, are kept.
 */
export const projectSettingsSchema = z.looseObject(
  projectSettingsShape(moduleSettingSchema, hubSettingSchema),
);

// The types list the known fields only; unknown keys the schemas keep are
// not typed.
const moduleSettingType = z.object(moduleSettingShape);
const hubSettingType = z.object(hubSettingShape);
const projectSettingsType = z.object(
  projectSettingsShape(moduleSettingType, hubSettingType),
);

export type ModuleSetting = z.infer<typeof moduleSettingType>;
export type HubSetting = z.infer<typeof hubSettingType>;
export type ProjectSettings = z.infer<typeof projectSettingsType>;
