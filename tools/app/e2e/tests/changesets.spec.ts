// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';
import { dismissSaveToast, editPage } from '../helpers.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// A changeset takes the edits of the user and their agents apart from the
// project, which does not change until the changeset is merged.

const EDIT = 'Written in the changeset';

let prefix: string;
let cardKey: string;

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];
  const tree = (await (
    await page.request.get(`/api/projects/${prefix}/tree`)
  ).json()) as { key: string }[];
  cardKey = tree[0].key;
});

async function activeChangeSet(page: Page): Promise<string | null> {
  const response = await page.request.get(
    `/api/projects/${prefix}/changesets/active`,
  );
  expect(response.ok()).toBeTruthy();
  const { changeSet } = (await response.json()) as {
    changeSet: { id: string } | null;
  };
  return changeSet?.id ?? null;
}

async function projectContent(page: Page): Promise<string> {
  const response = await page.request.get(
    `/api/projects/${prefix}/cards/${cardKey}/source`,
  );
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { content?: string }).content ?? '';
}

test('an edit in a changeset leaves the project as it was', async ({
  page,
}) => {
  await page.goto(`/projects/${prefix}/cards/${cardKey}`);
  const scope = page.getByTestId('changesetScopeButton');
  await expect(scope).toHaveText(t.changeset.scope.project);

  // Start a changeset from the project menu.
  await page.getByTestId('projectMenuButton').click();
  await page.getByRole('menuitem', { name: t.changeset.menu.start }).click();
  const dialog = page.getByRole('dialog', { name: t.changeset.start.title });
  await dialog
    .getByRole('textbox', { name: t.changeset.start.titleLabel })
    .fill('Explain changesets');
  await dialog.getByRole('button', { name: t.changeset.start.confirm }).click();

  // The app goes to the same card in the changeset, which agents now follow.
  const inChangeSet = new RegExp(
    `/projects/${prefix}/changesets/([a-z0-9]{8})/cards/${cardKey}$`,
  );
  await expect(page).toHaveURL(inChangeSet);
  const id = page.url().match(inChangeSet)![1];
  await expect(scope).toHaveText(/^Changeset:\s*Explain changesets$/);
  expect(await activeChangeSet(page)).toBe(id);

  // Links name the changeset, so that one opened in a new tab stays in it.
  await expect(page.locator('.breadcrumbs a').first()).toHaveAttribute(
    'href',
    `/projects/${prefix}/changesets/${id}/cards/${cardKey}`,
  );

  // The button that writes says where the edit goes.
  await editPage(page);
  await page.locator('.cm-content').fill(EDIT);
  const save = page.getByTestId('contentSaveButton');
  await expect(save).toHaveText(t.changeset.write.save);
  await save.click();
  await dismissSaveToast(page);
  await expect(page.getByText(EDIT)).toBeVisible();
  await expect(
    page.getByRole('switch', { name: t.changeset.tracked.highlight }),
  ).toBeVisible();

  // The project does not have the edit.
  expect(await projectContent(page)).not.toContain(EDIT);

  // Back in the project, the card is as it was, and agents follow the
  // project again.
  await scope.click();
  await page
    .getByRole('menuitem', { name: t.changeset.menu.backToProject })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/cards/${cardKey}$`),
  );
  await expect(scope).toHaveText(t.changeset.scope.project);
  await expect(
    page.getByRole('switch', { name: t.changeset.tracked.highlight }),
  ).toHaveCount(0);
  await expect(page.getByText(EDIT)).toHaveCount(0);
  expect(await activeChangeSet(page)).toBeNull();

  // The changeset is one of the user's open changesets, and keeps the edit.
  await scope.click();
  await page.getByRole('menuitem', { name: /^Explain changesets/ }).click();
  await expect(page).toHaveURL(inChangeSet);
  await expect(page.getByText(EDIT)).toBeVisible();
  expect(await activeChangeSet(page)).toBe(id);
});

test('a link to a changeset that does not exist says so', async ({ page }) => {
  await page.goto(`/projects/${prefix}/changesets/zzzz9999/cards/${cardKey}`);
  await expect(
    page.getByRole('heading', { name: t.changeset.unavailable.notFoundTitle }),
  ).toBeVisible();
  await page
    .getByRole('link', { name: t.changeset.unavailable.backToProject })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/cards/${cardKey}$`),
  );
  await expect(page.getByTestId('changesetScopeButton')).toHaveText(
    t.changeset.scope.project,
  );
});

test('a link to a discarded changeset says so', async ({ page }) => {
  const started = await page.request.post(
    `/api/projects/${prefix}/changesets`,
    { data: { title: 'Thrown away', activate: false } },
  );
  expect(started.ok()).toBeTruthy();
  const { id } = (await started.json()) as { id: string };
  const discarded = await page.request.delete(
    `/api/projects/${prefix}/changesets/${id}`,
  );
  expect(discarded.ok()).toBeTruthy();

  await page.goto(`/projects/${prefix}/changesets/${id}/cards/${cardKey}`);
  await expect(
    page.getByRole('heading', {
      name: t.changeset.unavailable.discardedTitle,
    }),
  ).toBeVisible();
  // No page of the changeset is shown, such as its card tree, and nothing
  // of it is left to look at.
  await expect(page.locator('[role="tree"]')).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: t.changeset.merge.showHistory }),
  ).toHaveCount(0);
  await page
    .getByRole('link', { name: t.changeset.unavailable.backToProject })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/cards/${cardKey}$`),
  );
});
