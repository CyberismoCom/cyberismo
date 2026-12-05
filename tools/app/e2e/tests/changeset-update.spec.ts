// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// An update from the project replays the changes of a changeset on the
// project as it is now. Where the project changed what a change is about,
// it stops for the user's decision.

const update = t.changeset.update;
const EDIT = 'A line written in the changeset';

let prefix: string;
let cards: { key: string; title: string }[];
let id: string;

async function editContent(
  page: Page,
  base: string,
  key: string,
  line: string,
) {
  const source = await page.request.get(`${base}/cards/${key}/source`);
  expect(source.ok()).toBeTruthy();
  const content = ((await source.json()) as { content?: string }).content ?? '';
  const edited = await page.request.patch(`${base}/cards/${key}`, {
    data: { content: `${content}\n${line}\n` },
  });
  expect(edited.ok()).toBeTruthy();
}

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];
  cards = (await (
    await page.request.get(`/api/projects/${prefix}/tree`)
  ).json()) as { key: string; title: string }[];

  // A changeset with one edit to the first card, made through its API
  // mount as an agent would make it.
  const started = await page.request.post(
    `/api/projects/${prefix}/changesets`,
    { data: { title: 'Update a card', activate: false } },
  );
  expect(started.ok()).toBeTruthy();
  id = ((await started.json()) as { id: string }).id;
  await editContent(
    page,
    `/api/projects/${prefix}/changesets/${id}`,
    cards[0].key,
    EDIT,
  );
});

test('an update completes when the project changed another part of the card', async ({
  page,
}) => {
  // The project renames the card that the changeset edits the content of.
  const renamed = await page.request.patch(
    `/api/projects/${prefix}/cards/${cards[0].key}`,
    { data: { metadata: { title: 'Renamed in the project' } } },
  );
  expect(renamed.ok()).toBeTruthy();

  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await expect(page.getByTestId('reviewBehind')).toBeVisible();
  await page.getByTestId('updateChangesetButton').click();

  const dialog = page.getByRole('dialog', { name: update.report.title });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(
    '1 change replayed. 1 applied as recorded.',
  );
  await dialog.getByRole('button', { name: update.report.close }).click();
  await expect(dialog).toHaveCount(0);

  // The report stays on the review page, and the changeset is no longer
  // behind the project.
  await expect(page.getByTestId('updateReportAlert')).toContainText(
    '1 change replayed.',
  );
  await expect(page.getByTestId('reviewBehind')).toHaveCount(0);

  // Another update has nothing to do.
  await page.getByTestId('updateChangesetButton').click();
  await expect(page.getByText(update.upToDate)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('an update stops where the project moved the card, and goes on with the decision', async ({
  page,
}) => {
  const { key, title } = cards[0];
  const moved = await page.request.patch(
    `/api/projects/${prefix}/cards/${key}`,
    { data: { state: 'Approve' } },
  );
  expect(moved.ok()).toBeTruthy();

  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await page.getByTestId('updateChangesetButton').click();

  const stop = page.getByRole('dialog', { name: 'Decide on change 1 of 1' });
  await expect(stop).toBeVisible();
  await expect(stop.getByTestId('stopReason')).toHaveAttribute(
    'data-reason',
    'transitioned',
  );
  await expect(stop).toContainText(update.stop.transitioned.headline);
  await expect(
    stop.getByRole('group', { name: 'From Draft to Approved' }),
  ).toBeVisible();
  await expect(stop).toContainText(`in ${title}`);
  await stop.getByRole('button', { name: update.stop.apply }).click();

  const report = page.getByRole('dialog', { name: update.report.title });
  await expect(report).toBeVisible();
  await expect(report).toContainText(
    'You decided on 1 change: 1 applied, 0 skipped.',
  );
  await report.getByRole('button', { name: update.report.review }).click();
  await expect(report).toHaveCount(0);
  // The changes show in the project view, with the panel of all of them.
  await expect(page).toHaveURL(
    new RegExp(`/projects/${prefix}/changesets/${id}/cards`),
  );
  await expect(page.getByTestId('allChangesPanel')).toBeVisible();

  // The changeset has the edit on the card as the project has it now.
  const card = (await (
    await page.request.get(
      `/api/projects/${prefix}/changesets/${id}/cards/${key}/source`,
    )
  ).json()) as { content?: string };
  expect(card.content).toContain(EDIT);
  const state = (await (
    await page.request.get(
      `/api/projects/${prefix}/changesets/${id}/cards/${key}`,
    )
  ).json()) as { workflowState?: string };
  expect(state.workflowState).toBe('Approved');
  const info = (await (
    await page.request.get(`/api/projects/${prefix}/changesets/${id}`)
  ).json()) as { behind: boolean };
  expect(info.behind).toBe(false);
});

test('an update that stopped can be cancelled', async ({ page }) => {
  const moved = await page.request.patch(
    `/api/projects/${prefix}/cards/${cards[0].key}`,
    { data: { state: 'Approve' } },
  );
  expect(moved.ok()).toBeTruthy();

  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await page.getByTestId('updateChangesetButton').click();
  const stop = page.getByRole('dialog', { name: 'Decide on change 1 of 1' });
  await stop.getByRole('button', { name: update.stop.cancel }).click();
  await expect(stop).toHaveCount(0);
  await expect(page.getByText(update.cancelled)).toBeVisible();

  // The changeset is as it was: still behind the project.
  await expect(page.getByTestId('reviewBehind')).toBeVisible();
});
