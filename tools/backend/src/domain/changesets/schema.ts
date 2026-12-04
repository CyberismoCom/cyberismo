// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { z } from 'zod';

// The data handler refuses an id that names no changeset, as not found.
const changeSetId = z.string().min(1);

export const changeSetParamSchema = z.object({
  id: changeSetId,
});

export const changedCardParamSchema = z.object({
  id: changeSetId,
  cardKey: z.string().min(1),
});

// A git object id: SHA-1, or SHA-256 in a repository that uses it.
export const attachmentParamSchema = changedCardParamSchema.extend({
  oid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, {
    message: 'Not a git object id',
  }),
});

export const listChangeSetsQuerySchema = z.object({
  includeClosed: z.enum(['true', 'false']).optional(),
});

export const startChangeSetSchema = z.object({
  // The data handler refuses a title that is empty once trimmed
  title: z.string(),
  // Also make it the one the user works in
  activate: z.boolean().optional(),
});

export const activateChangeSetSchema = z.object({
  id: changeSetId,
});

// Answers to the questions of an update or a revert, by question id
const decisionsSchema = z.record(z.string().min(1), z.enum(['apply', 'skip']));

export const updateChangeSetSchema = z.object({
  decisions: decisionsSchema.optional(),
});

// A person marks a card reviewed as they saw it: the fingerprint of the
// card's change that they were shown.
export const reviewedSchema = z.discriminatedUnion('reviewed', [
  z.object({ reviewed: z.literal(true), fingerprint: z.string().min(1) }),
  z.object({ reviewed: z.literal(false) }),
]);

export const revertSchema = z.object({
  planId: z.string().min(1),
  decisions: decisionsSchema.optional(),
});
