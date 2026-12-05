// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// A merge takes the changes of a changeset into the project, each with its
// own entry in the project's history; a discard throws them away. Both
// close the changeset, and the app goes back to the project.

const merge = t.changeset.merge;
const discard = t.changeset.discard;
const EDIT = 'A line written in the changeset';

let prefix: string;
let cardKey: string;
let id: string;

async function projectContent(page: Page): Promise<string> {
  const response = await page.request.get(
    `/api/projects/${prefix}/cards/${cardKey}/source`,
  );
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { content?: string }).content ?? '';
}

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];
  const tree = (await (
    await page.request.get(`/api/projects/${prefix}/tree`)
  ).json()) as { key: string }[];
  cardKey = tree[0].key;

  const started = await page.request.post(
    `/api/projects/${prefix}/changesets`,
    { data: { title: 'Explain changesets', activate: true } },
  );
  expect(started.ok()).toBeTruthy();
  id = ((await started.json()) as { id: string }).id;

  // Bob edits the card in the changeset, as an agent of his would.
  const base = `/api/projects/${prefix}/changesets/${id}`;
  const source = await page.request.get(`${base}/cards/${cardKey}/source`);
  expect(source.ok()).toBeTruthy();
  const content = ((await source.json()) as { content?: string }).content ?? '';
  const edited = await page.request.patch(`${base}/cards/${cardKey}?as=bob`, {
    data: { content: `${content}\n${EDIT}\n` },
  });
  expect(edited.ok()).toBeTruthy();
});

test('a merge takes the change into the project with its author', async ({
  page,
  backend,
}) => {
  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  const mergeButton = page.getByTestId('mergeChangesetButton');
  await expect(mergeButton).toBeEnabled();
  await mergeButton.click();

  const dialog = page.getByRole('dialog', { name: merge.title });
  await expect(dialog).toContainText(
    /^.*The 1 change of Explain changesets goes into .+ in one step: 1 card\./,
  );
  await expect(dialog.getByTestId('mergeNotReviewed')).toContainText(
    '1 card is not reviewed. You can merge it anyway.',
  );
  await dialog.getByRole('button', { name: merge.confirm }).click();

  // The app is back in the project, on the same card, which has the change.
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/cards/${cardKey}$`),
  );
  await expect(page.getByTestId('changesetScopeButton')).toHaveText(
    t.changeset.scope.project,
  );
  await expect(page.getByText(EDIT)).toBeVisible();
  expect(await projectContent(page)).toContain(EDIT);
  const notification = page
    .getByTestId('notification')
    .filter({ hasText: 'Merged Explain changesets into the project' });
  await expect(notification).toContainText(
    'Merged Explain changesets into the project: 1 change by 1 author.',
  );

  // The project's history has the change, by the one who made it.
  const log = execFileSync('git', ['log', '--format=%an <%ae>', '-n', '2'], {
    cwd: backend.projectPath,
    encoding: 'utf8',
  })
    .trim()
    .split('\n');
  expect(log[0]).toBe('Bob <bob@example.com>');

  // The changes stay as they were merged.
  await notification.getByRole('link', { name: merge.showHistory }).click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/changesets/${id}/review$`),
  );
  await expect(page.getByTestId('reviewMerged')).toContainText(
    'Merged into the project on',
  );
  await expect(page.getByTestId('reviewDetail')).toContainText('Bob');
  await expect(page.getByTestId('mergeChangesetButton')).toHaveCount(0);

  // Its other pages are closed with it, and link to what it merged.
  await page.goto(`/projects/${prefix}/changesets/${id}/cards/${cardKey}`);
  const closed = page.getByTestId('changesetUnavailable');
  await expect(closed).toBeVisible();
  await closed.getByRole('link', { name: merge.showHistory }).click();
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/changesets/${id}/review$`),
  );
});

test('a changeset behind the project is updated before a merge', async ({
  page,
}) => {
  // The project changes another card after the changeset started.
  const tree = (await (
    await page.request.get(`/api/projects/${prefix}/tree`)
  ).json()) as { key: string }[];
  const other = tree.find((card) => card.key !== cardKey) ?? tree[0];
  const renamed = await page.request.patch(
    `/api/projects/${prefix}/cards/${other.key}`,
    { data: { metadata: { title: 'Renamed in the project' } } },
  );
  expect(renamed.ok()).toBeTruthy();

  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await expect(page.getByTestId('reviewBehind')).toBeVisible();
  await expect(page.getByTestId('mergeChangesetButton')).toBeDisabled();

  await page.getByTestId('updateChangesetButton').click();
  const report = page.getByRole('dialog', {
    name: t.changeset.update.report.title,
  });
  await report
    .getByRole('button', { name: t.changeset.update.report.close })
    .click();
  await expect(page.getByTestId('reviewBehind')).toHaveCount(0);
  await expect(page.getByTestId('mergeChangesetButton')).toBeEnabled();
});

test('a discard leaves the project as it was', async ({ page }) => {
  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await page.getByTestId('discardChangesetButton').click();

  const dialog = page.getByRole('dialog', { name: discard.title });
  const confirm = dialog.getByRole('button', { name: discard.confirm });
  await expect(confirm).toBeDisabled();
  await dialog
    .getByRole('checkbox', {
      name: 'I acknowledge I want to discard 1 change',
    })
    .check();
  await confirm.click();

  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/cards/${cardKey}$`),
  );
  await expect(page.getByTestId('changesetScopeButton')).toHaveText(
    t.changeset.scope.project,
  );
  await expect(
    page
      .getByTestId('notification')
      .filter({ hasText: 'Discarded Explain changesets' }),
  ).toContainText('Edits go to the project again.');
  expect(await projectContent(page)).not.toContain(EDIT);

  // Agents follow the project again.
  const active = await page.request.get(
    `/api/projects/${prefix}/changesets/active`,
  );
  expect(((await active.json()) as { changeSet: unknown }).changeSet).toBe(
    null,
  );

  // Nothing of it is left to review.
  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await expect(page.getByTestId('changesetUnavailable')).toBeVisible();
});
