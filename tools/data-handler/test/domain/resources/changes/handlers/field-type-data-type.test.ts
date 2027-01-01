// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { logToStream } from '@cyberismo/node-common/log';

import { copyDir } from '../../../../../src/shared/utils/file-utils.js';
import type { Checkout } from '../../../../../src/state/checkout/checkout.js';
import { getTestProject } from '../../../../helpers/test-utils.js';
import { resourceName } from '../../../../../src/shared/utils/resource-utils.js';
import { ResourceMutations } from '../../../../../src/domain/resources/changes/resource-mutations.js';
import { Workspace } from '../../../../../src/api/workspace.js';
import {
  SYSTEM_ACTOR,
  SYSTEM_FRAME,
} from '../../../../../src/infra/tx/tx-record.js';
import { updateCardMetadata } from '../../../../../src/domain/cards/update.js';
import { PERMIT_ALL } from '../../../../../src/api/authorization.js';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-field-type-data-type');
const decisionRecordsPath = join(testDir, 'valid/decision-records');
let checkout: Checkout;

const fieldName = () => `${checkout.projectPrefix}/fieldTypes/finished`;

describe('FieldTypeDataTypeHandler', () => {
  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir(join(baseDir, '..', '..', '..', '..', 'test-data'), testDir);
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();

    // Ensure at least one card carries 'finished' with a non-null boolean value.
    const cards = checkout.cardTree
      .cards()
      .filter((c) => c.metadata && fieldName() in c.metadata);
    if (cards.length > 0 && cards[0].metadata) {
      cards[0].metadata[fieldName()] = true;
      await updateCardMetadata(checkout, cards[0], cards[0].metadata);
    }
  });
  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('converts values on every affected card and updates the field definition', async () => {
    const { warnings } = await Workspace.over(
      checkout,
      SYSTEM_ACTOR,
      PERMIT_ALL,
    ).changes.apply({
      kind: 'edit' as const,
      target: resourceName(fieldName()),
      updateKey: { key: 'dataType' as const },
      operation: {
        name: 'change' as const,
        target: 'boolean',
        to: 'shortText',
      },
    });

    expect(warnings).toEqual([]);
    const updated = checkout.resources.byType(fieldName(), 'fieldTypes').show();
    expect(updated.dataType).toBe('shortText');
    for (const card of checkout.cardTree.cards()) {
      const value = card.metadata?.[fieldName()];
      if (value === undefined || value === null) continue;
      expect(typeof value).toBe('string');
    }
  });

  it('applyCascade without a recorded source type leaves unconvertible values untouched', async () => {
    // Scalar change operations may be recorded without 'target' (the old
    // data type). When the conversion cannot be determined, card values must
    // be left as-is rather than cleared.
    const before = checkout.cardTree
      .cards()
      .filter((c) => c.metadata?.[fieldName()] != null)
      .map((c) => [c.key, c.metadata![fieldName()]] as const);
    expect(before.length).toBeGreaterThan(0);

    const mutations = new ResourceMutations(checkout);
    await checkout.lock.write(SYSTEM_FRAME, () =>
      mutations.apply(
        {
          kind: 'edit' as const,
          target: resourceName(fieldName()),
          updateKey: { key: 'dataType' as const },
          operation: { name: 'change' as const, to: 'number' },
        },
        { kind: 'replay', modulePrefix: checkout.projectPrefix },
      ),
    );

    for (const [key, value] of before) {
      const card = checkout.cardTree.cards().find((c) => c.key === key);
      expect(card?.metadata?.[fieldName()]).toBe(value);
    }
  });

  it('rejects a conversion that is not allowed', async () => {
    await expect(
      Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
        kind: 'edit' as const,
        target: resourceName(fieldName()),
        updateKey: { key: 'dataType' as const },
        operation: { name: 'change' as const, target: 'boolean', to: 'date' },
      }),
    ).rejects.toThrow(/Cannot change data type/);
  });

  it('returns a warning for each card value it cannot convert, without the value', async () => {
    const field = `${checkout.projectPrefix}/fieldTypes/obsoletedBy`;
    const card = checkout.cardTree.cards()[0];
    card.metadata![field] = 'private card text';
    await updateCardMetadata(checkout, card, card.metadata!);

    const { warnings } = await Workspace.over(
      checkout,
      SYSTEM_ACTOR,
      PERMIT_ALL,
    ).changes.apply({
      kind: 'edit' as const,
      target: resourceName(field),
      updateKey: { key: 'dataType' as const },
      operation: {
        name: 'change' as const,
        target: 'shortText',
        to: 'integer',
      },
    });

    expect(warnings).toEqual([
      {
        code: 'field-value-not-converted',
        message: `Could not convert field '${field}' in card '${card.key}' from shortText to integer; left it unchanged`,
        details: {
          cardKey: card.key,
          field,
          fromType: 'shortText',
          toType: 'integer',
        },
      },
    ]);
    expect(JSON.stringify(warnings)).not.toContain('private card text');
    expect(card.metadata![field]).toBe('private card text');
  });

  it('returns a warning for a card it cannot update after conversion', async () => {
    const card = checkout.cardTree
      .cards()
      .find((c) => c.metadata?.[fieldName()] === true)!;
    vi.spyOn(checkout, 'handleCardChanged').mockRejectedValueOnce(
      new Error('refresh failed'),
    );

    try {
      const { warnings } = await Workspace.over(
        checkout,
        SYSTEM_ACTOR,
        PERMIT_ALL,
      ).changes.apply({
        kind: 'edit' as const,
        target: resourceName(fieldName()),
        updateKey: { key: 'dataType' as const },
        operation: {
          name: 'change' as const,
          target: 'boolean',
          to: 'shortText',
        },
      });

      expect(warnings).toEqual([
        {
          code: 'card-not-updated',
          message: `Could not update card '${card.key}' after converting field '${fieldName()}' from boolean to shortText`,
          details: {
            cardKey: card.key,
            field: fieldName(),
            fromType: 'boolean',
            toType: 'shortText',
          },
        },
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('logs an unconvertible card value without the value itself', async () => {
    const card = checkout.cardTree
      .cards()
      .find((c) => c.metadata && fieldName() in c.metadata)!;
    card.metadata![fieldName()] = 'private card text';
    await updateCardMetadata(checkout, card, card.metadata!);
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });

    try {
      const mutations = new ResourceMutations(checkout);
      await checkout.lock.write(SYSTEM_FRAME, () =>
        mutations.apply(
          {
            kind: 'edit' as const,
            target: resourceName(fieldName()),
            updateKey: { key: 'dataType' as const },
            operation: {
              name: 'change' as const,
              target: 'shortText',
              to: 'integer',
            },
          },
          { kind: 'replay', modulePrefix: checkout.projectPrefix },
        ),
      );
    } finally {
      logToStream({ stream: { write: () => {} } });
    }

    expect(card.metadata![fieldName()]).toBe('private card text');
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: expect.stringContaining(`in card '${card.key}'`),
        err: expect.objectContaining({
          message: "Cannot convert from 'shortText' to 'integer'",
        }),
      }),
    );
    expect(lines.join('\n')).not.toContain('private card text');
  });

  it('does not log a card as unchanged when its update fails after conversion', async () => {
    const card = checkout.cardTree
      .cards()
      .find((c) => c.metadata?.[fieldName()] === true)!;
    vi.spyOn(checkout, 'handleCardChanged').mockRejectedValueOnce(
      new Error('refresh failed'),
    );
    const lines: string[] = [];
    logToStream({ stream: { write: (line) => lines.push(line) } });

    try {
      const mutations = new ResourceMutations(checkout);
      await checkout.lock.write(SYSTEM_FRAME, () =>
        mutations.apply(
          {
            kind: 'edit' as const,
            target: resourceName(fieldName()),
            updateKey: { key: 'dataType' as const },
            operation: {
              name: 'change' as const,
              target: 'boolean',
              to: 'shortText',
            },
          },
          { kind: 'replay', modulePrefix: checkout.projectPrefix },
        ),
      );
    } finally {
      logToStream({ stream: { write: () => {} } });
      vi.restoreAllMocks();
    }

    const warning = lines
      .map((line) => JSON.parse(line))
      .find((entry) => entry.err?.message === 'refresh failed');
    expect(warning).toMatchObject({
      level: 40,
      msg: expect.stringContaining(`card '${card.key}'`),
    });
    expect(warning.msg).not.toContain('unchanged');
  });
});
