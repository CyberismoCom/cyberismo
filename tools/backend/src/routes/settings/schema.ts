// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';
import { Validate } from '@cyberismo/data-handler';
import type { InstanceSettingsChange } from '@cyberismo/model';

const MAX_ANNOUNCEMENT_LENGTH = 2000;
// Far more projects than an instance has; a bound on what one change holds.
const MAX_PROJECTS = 1000;

const announcement = z.string().max(MAX_ANNOUNCEMENT_LENGTH).nullable();

const prefix = z.string().refine((s) => Validate.validatePrefix(s), {
  message: 'Invalid project prefix',
});

export const settingsChangeSchema = z.strictObject({
  readOnly: z.boolean().optional(),
  announcement: announcement.optional(),
  projects: z
    .record(
      prefix,
      z
        .strictObject({
          readOnly: z.boolean().optional(),
          announcement: announcement.optional(),
        })
        .nullable(),
    )
    .refine((projects) => Object.keys(projects).length <= MAX_PROJECTS, {
      message: `At most ${MAX_PROJECTS} projects in one change`,
    })
    .optional(),
}) satisfies z.ZodType<InstanceSettingsChange>;
