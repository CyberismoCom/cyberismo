// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { copyDir } from '../../../../src/shared/utils/file-utils.js';
import type { Checkout } from '../../../../src/state/checkout/checkout.js';
import { getTestProject } from '../../../helpers/test-utils.js';
import { ConfigurationLogger } from '../../../../src/infra/replay-log/configuration-logger.js';
import { resourceName } from '../../../../src/shared/utils/resource-utils.js';
import { Workspace } from '../../../../src/api/workspace.js';
import { SYSTEM_ACTOR } from '../../../../src/infra/tx/tx-record.js';
import { cardPath } from '../../../helpers/card-path.js';
import { PERMIT_ALL } from '../../../../src/api/authorization.js';

const baseDir = import.meta.dirname;
const testDir = join(baseDir, 'tmp-integration-template-rename');
const decisionRecordsPath = join(testDir, 'valid/decision-records');
let checkout: Checkout;

const TEMPLATE = 'decision/templates/decision';
const REPORT = 'decision/reports/testReport';
const LT = 'decision/linkTypes/test';

describe('Leaf rename mutation engine end-to-end', () => {
  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true });
    await copyDir(join(baseDir, '..', '..', '..', 'test-data'), testDir);
    checkout = getTestProject(decisionRecordsPath);
    await checkout.populateCaches();
  });
  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it('apply → log entry for a template rename', async () => {
    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'rename',
      target: resourceName(TEMPLATE),
      newIdentifier: 'decision-v2',
    });

    const newName = 'decision/templates/decision-v2';
    expect(checkout.resources.exists(TEMPLATE)).toBe(false);
    expect(checkout.resources.exists(newName)).toBe(true);

    const entries = await ConfigurationLogger.entries(checkout.basePath);
    expect(
      entries.some(
        (e) => e.operation === 'resource_rename' && e.target === TEMPLATE,
      ),
    ).toBe(true);
  });

  it('a renamed template can be instantiated without reopening the project', async () => {
    const cardsBefore = checkout.templateTree(TEMPLATE).cards();
    expect(cardsBefore.length).toBeGreaterThan(0);

    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'rename',
      target: resourceName(TEMPLATE),
      newIdentifier: 'decision-v2',
    });

    const newName = 'decision/templates/decision-v2';

    const cardsAfter = checkout.templateTree(newName).cards();
    expect(cardsAfter.map((card) => card.key).sort()).to.deep.equal(
      cardsBefore.map((card) => card.key).sort(),
    );
    expect(checkout.templateTree(TEMPLATE).cards()).toHaveLength(0);
    for (const card of cardsAfter) {
      expect(cardPath(checkout, card.key)).toContain('decision-v2');
    }

    const created = await Workspace.over(
      checkout,
      SYSTEM_ACTOR,
      PERMIT_ALL,
    ).cards.create(newName);
    expect(created.length).toBe(cardsBefore.length);
  });

  it('apply → log entry for a report rename', async () => {
    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'rename',
      target: resourceName(REPORT),
      newIdentifier: 'testReportV2',
    });

    expect(checkout.resources.exists('decision/reports/testReportV2')).toBe(
      true,
    );

    const entries = await ConfigurationLogger.entries(checkout.basePath);
    expect(
      entries.some(
        (e) => e.operation === 'resource_rename' && e.target === REPORT,
      ),
    ).toBe(true);
  });

  it('apply → link-type card-type edit records NO log entry', async () => {
    await Workspace.over(checkout, SYSTEM_ACTOR, PERMIT_ALL).changes.apply({
      kind: 'edit',
      target: resourceName(LT),
      updateKey: { key: 'sourceCardTypes' },
      operation: { name: 'add', target: 'decision/cardTypes/decision' },
    });

    const lt = checkout.resources.byType(LT, 'linkTypes').show();
    expect(lt!.sourceCardTypes).toContain('decision/cardTypes/decision');

    const entries = await ConfigurationLogger.entries(checkout.basePath);
    expect(entries).toHaveLength(0);
  });
});
