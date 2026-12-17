// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Page } from '@playwright/test';
import {
  WorkflowCategory,
  type SearchFilterOptions,
  type SearchRequest,
} from '@cyberismo/model';
import { test, expect } from '../fixtures.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

const hit = (i: number) => ({
  project: 'bat',
  key: `bat_hit${i}`,
  title: `Hit ${i}`,
  titleHighlights: [],
  cardType: 'test/cardTypes/page',
  cardTypeLabel: 'Page',
  workflowState: 'Draft',
  stateCategory: 'initial',
  matched: ['title'],
});

/** Answers searches from `total` made-up hits, and records the requests. */
async function fakeSearch(page: Page, total: number) {
  const requests: SearchRequest[] = [];
  await page.route('**/api/search', async (route) => {
    const request = route.request().postDataJSON() as SearchRequest;
    requests.push(request);
    const offset = request.offset ?? 0;
    const limit = request.limit ?? 20;
    const hits = Array.from(
      { length: Math.max(0, Math.min(limit, total - offset)) },
      (_, i) => hit(offset + i),
    );
    await route.fulfill({
      json: { hits, total, stale: false },
    });
  });
  return requests;
}

/** Answers the filter menus with one card type and two of its fields. */
async function fakeFilters(
  page: Page,
  change: Partial<SearchFilterOptions> = {},
) {
  const options: SearchFilterOptions = {
    cardTypes: [{ value: 'test/cardTypes/page', label: 'Page' }],
    states: [],
    labels: [],
    fields: [
      {
        value: 'test/fieldTypes/colour',
        label: 'Colour',
        dataType: 'enum',
        values: [
          { value: 'red', label: 'Red' },
          { value: 'blue', label: 'Blue' },
        ],
      },
      { value: 'test/fieldTypes/size', label: 'Size', dataType: 'integer' },
    ],
    ...change,
  };
  await page.route('**/api/search/filters', (route) =>
    route.fulfill({ json: options }),
  );
}

/** The field filters in the page's URL. */
const fieldsInUrl = (page: Page) =>
  new URL(page.url()).searchParams.getAll('f').map((f) => JSON.parse(f));

test.describe('Search', () => {
  test.beforeAll(async ({ resetProject }) => {
    await resetProject();
  });

  test('Ctrl+K, type and Enter opens the card', async ({ page }) => {
    await page.goto('/projects/bat/cards');
    // The card list forwards to the first card; a route change closes search.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Untitled page content' }),
    ).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    const box = page.getByRole('dialog').getByLabel(t.searchCards);
    await expect(box).toBeFocused();
    await box.fill('untitled pag');
    await expect(
      page.getByRole('option', { name: /Untitled page content/ }),
    ).toBeVisible();
    await box.press('Enter');
    await expect(page).toHaveURL(/\/projects\/bat\/cards\/bat_\w+$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('Show more loads the next page', async ({ page }) => {
    const requests = await fakeSearch(page, 120);
    await page.goto('/projects/bat/search?q=hit');
    await expect(
      page.getByText(t.search.cardCount_other.replace('{{count}}', '120')),
    ).toBeVisible();
    await expect(page.locator('[data-row]')).toHaveCount(50);
    await page.getByRole('button', { name: t.search.showMore }).click();
    await expect(page.locator('[data-row]')).toHaveCount(100);
    await expect(page).toHaveURL(/[?&]n=100/);
    expect(requests.map((r) => [r.offset, r.limit])).toEqual([
      [0, 50],
      [50, 50],
    ]);
    await page.getByRole('button', { name: t.search.showMore }).click();
    await expect(page.locator('[data-row]')).toHaveCount(120);
    await expect(
      page.getByRole('button', { name: t.search.showMore }),
    ).toHaveCount(0);
  });

  test('a filter change pushes the URL, and Back undoes it', async ({
    page,
  }) => {
    const requests = await fakeSearch(page, 3);
    await page.goto('/projects/bat/search?q=hit');
    await expect(page.locator('[data-row]')).toHaveCount(3);
    await page
      .getByRole('button', { name: t.search.cardType, exact: true })
      .click();
    await page.getByLabel('test/cardTypes/page', { exact: true }).click();
    await expect(page).toHaveURL(/[?&]type=/);
    await expect.poll(() => requests.at(-1)?.filters?.[0]?.on).toBe('cardType');
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]type=/);
    await expect(
      page.getByRole('button', { name: t.search.cardType, exact: true }),
    ).toBeVisible();
  });

  test('a new field filter stays open, and a range is kept on an outside click', async ({
    page,
  }) => {
    await fakeSearch(page, 3);
    await fakeFilters(page);
    await page.goto('/projects/bat/search?q=hit&type=test%2FcardTypes%2Fpage');
    await expect(page.locator('[data-row]')).toHaveCount(3);
    const more = page.getByRole('button', { name: t.search.moreFilters });

    await more.click();
    await page.getByRole('dialog').getByText('Colour').click();
    const colour = page.getByRole('dialog', { name: 'Colour' });
    await colour.getByLabel('Red').click();
    await expect
      .poll(() => fieldsInUrl(page))
      .toMatchObject([{ name: 'test/fieldTypes/colour', anyOf: ['red'] }]);
    // The panel of the new filter is still open for a second value.
    await colour.getByLabel('Blue').click();
    await expect
      .poll(() => fieldsInUrl(page)[0]?.anyOf)
      .toEqual(['red', 'blue']);
    await page.keyboard.press('Escape');

    await more.click();
    await page.getByRole('dialog').getByText('Size').click();
    await page
      .getByRole('dialog', { name: 'Size' })
      .getByRole('spinbutton')
      .first()
      .fill('5');
    // A click outside closes the panel before the input loses the focus.
    await page
      .getByText(t.search.cardCount_other.replace('{{count}}', '3'))
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() => fieldsInUrl(page)[1])
      .toMatchObject({
        name: 'test/fieldTypes/size',
        between: [5, null],
      });
  });

  test('an exact key in capitals opens its card with Enter at once', async ({
    page,
  }) => {
    await page.goto('/projects/bat/cards');
    await expect(page).toHaveURL(/\/cards\/bat_\w+$/);
    const key = page.url().split('/').at(-1)!;
    await page.goto('/projects/bat/configuration/general');
    await page.getByTestId('toolbarSearch').click();
    const box = page.getByRole('dialog').getByLabel(t.searchCards);
    await box.fill(key.toUpperCase());
    await box.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/projects/bat/cards/${key}$`));
  });

  test('an unavailable search offers Retry', async ({ page }) => {
    let fail = true;
    await page.route('**/api/search', async (route) => {
      if (fail) return route.fulfill({ status: 503, json: {} });
      await route.fulfill({
        json: { hits: [hit(1)], total: 1, stale: false },
      });
    });
    await page.goto('/projects/bat/search?q=hit');
    await expect(page.getByText(t.search.unavailable)).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: t.search.retry }).click();
    await expect(page.locator('[data-row]')).toHaveCount(1);
  });

  test('a refused filter offers Clear filters', async ({ page }) => {
    await page.route('**/api/search', (route) =>
      route.fulfill({ status: 400, json: {} }),
    );
    await page.goto('/projects/bat/search?q=hit&type=test%2FcardTypes%2Fpage');
    await expect(page.getByText(t.search.malformed)).toBeVisible();
    await page
      .getByRole('alert')
      .getByRole('button', { name: t.search.clearFilters })
      .click();
    await expect(page).not.toHaveURL(/[?&]type=/);
  });

  test('a state category in one project becomes its states, in place', async ({
    page,
  }) => {
    await fakeSearch(page, 3);
    await fakeFilters(page, {
      states: [
        {
          category: WorkflowCategory.active,
          options: [
            { value: 'Doing', label: 'Doing' },
            { value: 'Review', label: 'Review' },
          ],
        },
      ],
    });
    await page.goto('/projects/bat/search?q=hit');
    await page.goto('/projects/bat/search?q=hit&state=%40active');
    const length = await page.evaluate(() => history.length);
    await expect(page).toHaveURL(/state=Doing&state=Review/);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });

  test('a link with n loads in requests of up to 100', async ({ page }) => {
    const requests = await fakeSearch(page, 120);
    await page.goto('/projects/bat/search?q=hit&n=150');
    await expect(page.locator('[data-row]')).toHaveCount(120);
    expect(requests.map((r) => [r.offset, r.limit])).toEqual([
      [0, 100],
      [100, 20],
    ]);
  });

  test.describe('on a phone', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    test.skip(
      ({ browserName }) => browserName === 'firefox',
      'Firefox has no mobile emulation',
    );

    test('Filters opens one sheet; a change applies at once', async ({
      page,
    }) => {
      await fakeSearch(page, 3);
      await fakeFilters(page);
      await page.goto('/projects/bat/search?q=hit');
      await expect(page.locator('[data-row]')).toHaveCount(3);
      const button = page.getByRole('button', {
        name: t.search.filters,
        exact: true,
      });
      await button.tap();
      const sheet = page.getByRole('dialog', { name: t.search.filters });
      await expect(sheet).toHaveAttribute('aria-modal', 'true');

      await sheet.getByRole('button', { name: /^Card type/ }).tap();
      await sheet.getByLabel('Page', { exact: true }).tap();
      await expect(page).toHaveURL(/[?&]type=/);
      await expect(
        sheet.getByText(t.search.fieldsOf.replace('{{type}}', 'Page')),
      ).toBeVisible();

      await sheet.getByRole('button', { name: /^Colour/ }).tap();
      await sheet.getByLabel('Red').tap();
      await expect
        .poll(() => fieldsInUrl(page))
        .toMatchObject([{ name: 'test/fieldTypes/colour', anyOf: ['red'] }]);
      // The row stays open for a second value.
      await expect(sheet.getByLabel('Blue')).toBeVisible();

      await sheet
        .getByRole('button', {
          name: t.search.showCards_other.replace('{{count}}', '3'),
        })
        .tap();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(
        page.getByRole('button', {
          name: t.search.filtersCount.replace('{{count}}', '2'),
        }),
      ).toBeFocused();
    });

    test('a range typed in the sheet is kept by Show N cards', async ({
      page,
    }) => {
      await fakeSearch(page, 3);
      await fakeFilters(page);
      await page.goto(
        '/projects/bat/search?q=hit&type=test%2FcardTypes%2Fpage',
      );
      await expect(page.locator('[data-row]')).toHaveCount(3);
      await page.getByRole('button', { name: /^Filters/ }).tap();
      const sheet = page.getByRole('dialog', { name: t.search.filters });
      await sheet.getByRole('button', { name: /^Size/ }).tap();
      await sheet.getByRole('spinbutton').first().fill('5');
      await sheet
        .getByRole('button', {
          name: t.search.showCards_other.replace('{{count}}', '3'),
        })
        .tap();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect
        .poll(() => fieldsInUrl(page))
        .toMatchObject([{ name: 'test/fieldTypes/size', between: [5, null] }]);
    });
  });
});
