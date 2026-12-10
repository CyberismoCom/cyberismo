// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';
import { Validate } from '@cyberismo/data-handler';
import type {
  InstanceProjectSettingsChange,
  InstanceSettingsChange,
} from '@cyberismo/model';

export const MAX_ANNOUNCEMENT_LENGTH = 2000;

const announcement = z.string().max(MAX_ANNOUNCEMENT_LENGTH).nullable();

export const settingsChangeSchema = z.strictObject({
  readOnly: z.boolean().optional(),
  announcement: announcement.optional(),
}) satisfies z.ZodType<InstanceSettingsChange>;

export const projectSettingsChangeSchema = z.strictObject({
  readOnly: z.boolean().optional(),
  announcement: announcement.optional(),
}) satisfies z.ZodType<InstanceProjectSettingsChange>;

export const projectParamSchema = z.object({
  prefix: z.string().refine((s) => Validate.validatePrefix(s), {
    message: 'Invalid project prefix',
  }),
});
