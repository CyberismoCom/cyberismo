// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

// The review page of a changeset lists what it changes, and the user marks
// each card reviewed as they saw it.

const review = t.changeset.reviewPage;
const ADDED = 'A line written in the changeset';

let prefix: string;
let cardKey: string;
let cardTitle: string;
let id: string;

test.beforeEach(async ({ page, resetProject }) => {
  await resetProject();
  await page.goto('/');
  await expect(page).toHaveURL(/\/projects\//);
  prefix = page.url().split('/projects/')[1].split('/')[0];
  const tree = (await (
    await page.request.get(`/api/projects/${prefix}/tree`)
  ).json()) as { key: string; title: string }[];
  ({ key: cardKey, title: cardTitle } = tree[0]);

  // A changeset with one edit to the card, made through its API mount as
  // an agent would make it.
  const started = await page.request.post(
    `/api/projects/${prefix}/changesets`,
    { data: { title: 'Review a card', activate: false } },
  );
  expect(started.ok()).toBeTruthy();
  id = ((await started.json()) as { id: string }).id;
  const source = await page.request.get(
    `/api/projects/${prefix}/changesets/${id}/cards/${cardKey}/source`,
  );
  const content = ((await source.json()) as { content?: string }).content ?? '';
  const edited = await page.request.patch(
    `/api/projects/${prefix}/changesets/${id}/cards/${cardKey}`,
    { data: { content: `${content}\n${ADDED}\n` } },
  );
  expect(edited.ok()).toBeTruthy();
});

test('a card is reviewed from the list with the keyboard', async ({ page }) => {
  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Review a card' }),
  ).toBeVisible();

  // The list has the card, which is not reviewed yet.
  const cards = page.getByRole('listbox', { name: review.cardsList });
  const row = cards.getByRole('option').filter({ hasText: cardTitle });
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await expect(row).toContainText(review.kind.modified);
  await expect(
    row.getByRole('img', { name: review.mark.reviewed }),
  ).toHaveCount(0);
  await expect(page.getByTestId('reviewMeta')).toContainText(
    '0 of 1 card reviewed',
  );

  // The detail shows the line that the changeset added.
  const added = page.getByTestId('diffLine').filter({ hasText: ADDED }).first();
  await expect(added).toHaveAttribute('data-kind', 'added');
  await expect(added.getByLabel(review.detail.added)).toHaveText('+');
  await expect(page.getByTestId('changeHistory')).toBeVisible();

  // Enter goes to the detail, Escape back to the list, and Space marks the
  // card reviewed.
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('changeHeading')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await page.keyboard.press(' ');

  const mark = row.getByRole('img', { name: review.mark.reviewed });
  await expect(mark).toBeVisible();
  // The mark has the colour of success, not that of the text around it.
  const [markColour, successColour] = await mark.evaluate((element) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--joy-palette-success-plainColor)';
    document.body.append(probe);
    const colours = [
      getComputedStyle(element).color,
      getComputedStyle(probe).color,
    ];
    probe.remove();
    return colours;
  });
  expect(markColour).toBe(successColour);
  await expect(page.getByTestId('reviewMeta')).toContainText(
    '1 of 1 card reviewed',
  );
  await expect(
    page.getByRole('button', { name: review.detail.removeMark }),
  ).toBeVisible();
  await expect(page.getByTestId('changeHistory')).toContainText(
    review.history.youReviewed,
  );

  // The backend keeps the mark.
  const changes = (await (
    await page.request.get(`/api/projects/${prefix}/changesets/${id}/changes`)
  ).json()) as { counts: { reviewed: number } };
  expect(changes.counts.reviewed).toBe(1);

  // A change after the review makes the mark lapse.
  const edited = await page.request.patch(
    `/api/projects/${prefix}/changesets/${id}/cards/${cardKey}`,
    { data: { content: `${ADDED}\nAnd one more line\n` } },
  );
  expect(edited.ok()).toBeTruthy();
  await page.reload();
  await expect(
    row.getByRole('img', { name: review.mark.changedAfterReview }),
  ).toBeVisible();
  await expect(page.getByTestId('changedAfterReview')).toContainText(
    review.detail.changedAfterReview,
  );
  await expect(page.getByTestId('changeHistory')).toContainText(
    review.history.lapsed,
  );
});

test('the changes of a card are undone through their plan', async ({
  page,
}) => {
  await page.goto(`/projects/${prefix}/changesets/${id}/review`);
  const cards = page.getByRole('listbox', { name: review.cardsList });
  await expect(cards.getByRole('option')).toHaveCount(1);

  await page.getByTestId('undoChangesButton').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('revertPlan')).toBeVisible();
  await dialog.getByRole('button', { name: review.revert.confirm }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(review.noChanges)).toBeVisible();
});
