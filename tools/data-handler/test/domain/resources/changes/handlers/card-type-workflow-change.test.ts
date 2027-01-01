// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { copyDir } from '../../../../../src/shared/utils/file-utils.js';
import type { Checkout } from '../../../../../src/state/checkout/checkout.js';
import { getTestProject } from '../../../../helpers/test-utils.js';
import { resourceName } from '../../../../../src/shared/utils/resource-utils.js';
import { Workspace } from '../../../../../src/api/workspace.js';
import { SYSTEM_ACTOR } from '../../../../../src/infra/tx/tx-record.js';
import { PERMIT_ALL } from '../../../../../src/api/authorization.js';
import { updateCardMetadata } from '../../../../../src/domain/cards/update.js';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-card-type-workflow');
const decisionRecordsPath = join(testDir, 'valid/decision-records');
let checkout: Checkout;

const cardTypeName = () => `${checkout.projectPrefix}/cardTypes/decision`;
const fromWorkflow = () => `${checkout.projectPrefix}/workflows/decision`;
const toWorkflow = () => `${checkout.projectPrefix}/workflows/simple`;

describe('CardTypeWorkflowChangeHandler', () => {
  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir(join(baseDir, '..', '..', '..', '..', 'test-data'), testDir);
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();
  });
  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('rejects incomplete mappings the same way verifyStateMapping does', async () => {
    await expect(
      Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
        kind: 'edit' as const,
        target: resourceName(cardTypeName()),
        updateKey: { key: 'workflow' },
        operation: {
          name: 'change' as const,
          target: fromWorkflow(),
          to: toWorkflow(),
          mappingTable: {
            stateMapping: { Draft: 'Created', Approved: 'Approved' },
          },
        },
      }),
    ).rejects.toThrow(/State mapping validation failed/);
  });

  it('applies the state mapping when provided', async () => {
    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'edit' as const,
      target: resourceName(cardTypeName()),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change' as const,
        target: fromWorkflow(),
        to: toWorkflow(),
        mappingTable: {
          stateMapping: {
            Draft: 'Created',
            Approved: 'Approved',
            Rejected: 'Deprecated',
            Rerejected: 'Deprecated',
            Deprecated: 'Deprecated',
          },
        },
      },
    });
    const updated = checkout.resources
      .byType(cardTypeName(), 'cardTypes')
      .show();
    expect(updated.workflow).toBe(toWorkflow());
    for (const card of checkout.cardTree.cards()) {
      if (card.metadata?.cardType === cardTypeName()) {
        expect(['Created', 'Approved', 'Deprecated']).toContain(
          card.metadata.workflowState,
        );
      }
    }
  });

  it('warns of card states the mapping does not cover', async () => {
    const card = checkout.cardTree
      .cards()
      .find((c) => c.metadata?.cardType === cardTypeName())!;
    await updateCardMetadata(checkout, card, {
      ...card.metadata!,
      workflowState: 'Unknown',
    });
    const { warnings } = await Workspace.over(
      checkout,
      SYSTEM_ACTOR,
      PERMIT_ALL,
    ).changes.apply({
      kind: 'edit' as const,
      target: resourceName(cardTypeName()),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change' as const,
        target: fromWorkflow(),
        to: toWorkflow(),
        mappingTable: {
          stateMapping: {
            Draft: 'Created',
            Approved: 'Approved',
            Rejected: 'Deprecated',
            Rerejected: 'Deprecated',
            Deprecated: 'Deprecated',
          },
        },
      },
    });
    expect(warnings).toEqual([
      {
        code: 'workflow-state-not-mapped',
        message: 'Found unmapped states that were not updated: Unknown',
        details: { cardType: cardTypeName(), states: ['Unknown'] },
      },
    ]);
    const after = checkout.cardTree.cards().find((c) => c.key === card.key);
    expect(after?.metadata?.workflowState).toBe('Unknown');
  });

  it('changes the workflow reference but leaves card states when no mapping is given', async () => {
    const before = new Map(
      checkout.cardTree
        .cards()
        .filter((c) => c.metadata?.cardType === cardTypeName())
        .map((c) => [c.key, c.metadata!.workflowState]),
    );
    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'edit' as const,
      target: resourceName(cardTypeName()),
      updateKey: { key: 'workflow' },
      operation: {
        name: 'change' as const,
        target: fromWorkflow(),
        to: toWorkflow(),
      },
    });

    const updated = checkout.resources
      .byType(cardTypeName(), 'cardTypes')
      .show();
    expect(updated.workflow).toBe(toWorkflow());
    // With no state mapping, card workflowState is untouched.
    for (const card of checkout.cardTree.cards()) {
      if (card.metadata?.cardType === cardTypeName()) {
        expect(card.metadata.workflowState).toBe(before.get(card.key));
      }
    }
  });
});
