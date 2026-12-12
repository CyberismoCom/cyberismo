// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';

import type { Credentials } from './project-interfaces.js';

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

const moduleSettingShape = {
  name: projectPrefixSchema,
  location: z.string(),
  private: z.boolean().optional(),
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

/**
 * Module configuration as stored in `cardsConfig.json`. Unknown keys (e.g. a
 * legacy `branch`) are kept.
 */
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
// not typed. These are type-level only: parsing always uses the loose
// schemas above.
type ModuleSettingObject = z.ZodObject<typeof moduleSettingShape>;
type HubSettingObject = z.ZodObject<typeof hubSettingShape>;
type ProjectSettingsObject = z.ZodObject<
  ReturnType<typeof projectSettingsShape<ModuleSettingObject, HubSettingObject>>
>;

/** A module declaration as stored in `cardsConfig.json`. */
export type StoredModuleSetting = z.output<ModuleSettingObject>;

/** A module declaration in memory; credentials are not part of the stored format. */
export type ModuleSetting = StoredModuleSetting & { credentials?: Credentials };

export type HubSetting = z.output<HubSettingObject>;

/** Project's settings (= `cardsConfig.json`), in memory. */
export type ProjectSettings = Omit<
  z.output<ProjectSettingsObject>,
  'modules'
> & {
  modules: ModuleSetting[];
};
