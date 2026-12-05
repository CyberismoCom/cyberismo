// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// In a changeset, every write of the app goes to the changeset, macros
// too. Their buttons come from the card content, so their labels cannot
// say where the write goes: this checks that it goes there all the same.

let prefix: string;
let hostKey: string;
let id: string;

type TreeCard = { key: string; children?: TreeCard[] };

// Every card key of a tree, its children included.
const keysOf = (cards: TreeCard[]): string[] =>
  cards.flatMap((card) => [card.key, ...keysOf(card.children ?? [])]);

async function projectKeys(page: Page): Promise<string[]> {
  const response = await page.request.get(`/api/projects/${prefix}/tree`);
  expect(response.ok()).toBeTruthy();
  return keysOf((await response.json()) as TreeCard[]).sort();
}

async function stateOf(page: Page, base: string, key: string) {
  const response = await page.request.get(`${base}/cards/${key}`);
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { workflowState?: string }).workflowState;
}

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];

  // A page in the project with a create cards macro, and a report whose
  // action macros transition the page.
  const created = await page.request.post(
    `/api/projects/${prefix}/cards/root`,
    { data: { template: 'test/templates/page' } },
  );
  expect(created.ok()).toBeTruthy();
  hostKey = ((await created.json()) as { key: string }[])[0].key;
  const patched = await page.request.patch(
    `/api/projects/${prefix}/cards/${hostKey}`,
    {
      data: {
        metadata: { title: 'Macro host' },
        content: [
          '{{#createCards}}',
          '"template": "test/templates/page",',
          '"buttonLabel": "Create a page"',
          '{{/createCards}}',
          '',
          '{{#report}}"name": "test/reports/actionTest"{{/report}}',
        ].join('\n'),
      },
    },
  );
  expect(patched.ok()).toBeTruthy();

  const started = await page.request.post(
    `/api/projects/${prefix}/changesets`,
    { data: { title: 'Use macros', activate: false } },
  );
  expect(started.ok()).toBeTruthy();
  id = ((await started.json()) as { id: string }).id;
});

test('macros in a changeset write to the changeset only', async ({ page }) => {
  const before = await projectKeys(page);
  const changeSetBase = `/api/projects/${prefix}/changesets/${id}`;
  const hostPath = `/projects/${prefix}/changesets/${id}/cards/${hostKey}`;
  const openHost = async () => {
    await page.goto(hostPath);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Macro host' }),
    ).toBeVisible();
  };

  // The create cards macro creates the card in the changeset and opens it
  // there.
  await openHost();
  await page
    .locator('.doc')
    .getByRole('button', { name: 'Create a page' })
    .click();
  await expect(page.getByText(t.createCard.success)).toBeVisible();
  const inChangeSet = new RegExp(
    `/projects/${prefix}/changesets/${id}/cards/([^/]+)$`,
  );
  await expect(page).not.toHaveURL(hostPath);
  await expect(page).toHaveURL(inChangeSet);
  const createdKey = page.url().match(inChangeSet)![1];
  expect(createdKey).not.toBe(hostKey);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Untitled page' }),
  ).toBeVisible();

  // The action macro transitions the page in the changeset.
  await openHost();
  const state = page.getByTestId('stateSelectorButton');
  await expect(state).toHaveText('Draft');
  await page.locator('.doc').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText(t.action.ran)).toBeVisible();
  await expect(state).toHaveText('Approved');

  // The changeset has the new card and the transition.
  const response = await page.request.get(`${changeSetBase}/changes`);
  expect(response.ok()).toBeTruthy();
  const { cards } = (await response.json()) as {
    cards: {
      key: string;
      kind: string;
      fields: { name: string; before: unknown; after: unknown }[];
    }[];
  };
  expect(cards.find((card) => card.key === createdKey)?.kind).toBe('created');
  const host = cards.find((card) => card.key === hostKey);
  expect(host?.kind).toBe('modified');
  expect(host?.fields).toContainEqual({
    name: 'workflowState',
    before: 'Draft',
    after: 'Approved',
  });
  expect(await stateOf(page, changeSetBase, hostKey)).toBe('Approved');

  // The project has neither.
  expect(await projectKeys(page)).toEqual(before);
  expect(before).not.toContain(createdKey);
  expect(await stateOf(page, `/api/projects/${prefix}`, hostKey)).toBe('Draft');
});
