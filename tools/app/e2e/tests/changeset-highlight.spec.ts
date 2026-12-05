// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// In an open changeset, the project view highlights the changes where they
// are: in the tree, on the cards and in the panel of all changes.

const tracked = t.changeset.tracked;
const ADDED = 'A line written in the changeset';
const NEW_TITLE = 'A card made in the changeset';
const DELETED_TITLE = 'A card that the changeset deletes';

let prefix: string;
let cardKey: string;
let id: string;

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];
  const api = `/api/projects/${prefix}`;
  const tree = (await (await page.request.get(`${api}/tree`)).json()) as {
    key: string;
  }[];
  cardKey = tree[0].key;

  // A card in the project for the changeset to delete.
  const made = await page.request.post(`${api}/cards/root`, {
    data: { template: 'test/templates/page' },
  });
  const doomed = ((await made.json()) as { key: string }[])[0].key;
  await page.request.patch(`${api}/cards/${doomed}`, {
    data: { metadata: { title: DELETED_TITLE } },
  });

  // A changeset that edits the content of the first card, makes a card
  // under it, and deletes the other card, as an agent would.
  const started = await page.request.post(`${api}/changesets`, {
    data: { title: 'Highlight the changes', activate: false },
  });
  id = ((await started.json()) as { id: string }).id;
  const inChangeSet = `${api}/changesets/${id}`;
  const source = await page.request.get(
    `${inChangeSet}/cards/${cardKey}/source`,
  );
  const content = ((await source.json()) as { content?: string }).content ?? '';
  await page.request.patch(`${inChangeSet}/cards/${cardKey}`, {
    data: { content: `${content}\n${ADDED}\n` },
  });
  const child = await page.request.post(`${inChangeSet}/cards/${cardKey}`, {
    data: { template: 'test/templates/page' },
  });
  const childKey = ((await child.json()) as { key: string }[])[0].key;
  await page.request.patch(`${inChangeSet}/cards/${childKey}`, {
    data: { metadata: { title: NEW_TITLE } },
  });
  const removed = await page.request.delete(`${inChangeSet}/cards/${doomed}`);
  expect(removed.ok()).toBeTruthy();
});

test('the changes show in the project view, one at a time', async ({
  page,
}) => {
  await page.goto(`/projects/${prefix}/changesets/${id}/cards/${cardKey}`);
  const toggle = page.getByRole('switch', { name: tracked.highlight });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByTestId('changeNavigationBar')).toHaveCount(0);
  await expect(page.getByText(DELETED_TITLE)).toHaveCount(0);

  await toggle.click();
  const bar = page.getByTestId('changeNavigationBar');
  await expect(bar).toBeVisible();

  // The tree marks the new card and keeps the deleted one, with a legend.
  await expect(page.getByTestId('treeLegend')).toBeVisible();
  await expect(
    page.getByRole('treeitem').filter({ hasText: DELETED_TITLE }),
  ).toBeVisible();
  await expect(page.locator('del', { hasText: DELETED_TITLE })).toBeVisible();

  // The open card is at its first change, its content, which shows in its
  // source with the added line marked.
  const position = page.getByTestId('changePosition');
  await expect(position).toContainText('Change 1 of 3');
  await expect(position).toContainText(tracked.stop.content);
  await expect(page.getByTestId('cardChangeBanner')).toContainText(
    tracked.banner.lead.modified,
  );
  await expect(
    page.locator('[data-cy="sourceLine"][data-kind="added"]', {
      hasText: ADDED,
    }),
  ).toBeVisible();

  // The review mark is on the banner of the card.
  await page.getByTestId('markReviewedButton').click();
  await expect(page.getByTestId('markReviewedButton')).toHaveText(
    tracked.banner.reviewed,
  );

  // "Next change" goes to the new card, and then to the deleted one.
  await page.getByTestId('nextChangeButton').click();
  await expect(position).toContainText('Change 2 of 3');
  await expect(page.getByRole('heading', { name: NEW_TITLE })).toBeVisible();
  await expect(page.getByTestId('cardChangeBanner')).toContainText(
    tracked.banner.lead.created,
  );
  await page.getByTestId('nextChangeButton').click();
  await expect(position).toContainText('Change 3 of 3');
  await expect(page.getByTestId('nextChangeButton')).toBeDisabled();
  await expect(page.getByTestId('deletedCardView')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: DELETED_TITLE }),
  ).toBeVisible();
  await expect(page.getByTestId('undoCardChangesButton')).toHaveText(
    tracked.banner.restore,
  );

  // The panel lists every change, and a change in it goes to its card.
  await page.getByTestId('allChangesButton').click();
  const panel = page.getByTestId('allChangesPanel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('allChangesStop')).toHaveCount(3);
  await panel.getByTestId('allChangesStop').first().click();
  await expect(position).toContainText('Change 1 of 3');
  await expect(page).toHaveURL(new RegExp(`/cards/${cardKey}\\?change=`));

  // The switch is kept for the changeset.
  await page.reload();
  await expect(
    page.getByRole('switch', { name: tracked.highlight }),
  ).toBeChecked();
  await expect(page.getByTestId('allChangesPanel')).toBeVisible();
});
