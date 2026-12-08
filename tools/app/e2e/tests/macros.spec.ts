// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { test, expect } from '../fixtures.js';
import type { Page } from '@playwright/test';
import { editPage, dismissSaveToast, typeIntoCodeMirror } from '../helpers.js';
import t from '../../src/locales/en/translation.json' with { type: 'json' };

test.describe.configure({ mode: 'serial' });

// Macro typing sequences (translated from Cypress DSL).
// Cypress `{{}` escapes a literal `{`; in Playwright we just type `{` directly.
// `{rightArrow}` → `{ press: 'ArrowRight' }`. `{moveToEnd}` → `{ press: 'End' }`.

const percentageMacro: Array<string | { press: string }> = [
  '{{#percentage',
  { press: 'End' },
  '"title": "Work done","value": 2,"legend": "of Assets","colour": "blue"',
  '{{/percentage',
  { press: 'End' },
];

const scoreCardMacro: Array<string | { press: string }> = [
  '{{#scoreCard',
  { press: 'End' },
  '"title": "Security control adoption","value": 30,"unit": "%","legend": "In progress"',
  '{{/scoreCard',
  { press: 'End' },
];

const vegaLiteMacro: Array<string | { press: string }> = [
  '{{#vegaLite',
  { press: 'End' },
  '"spec":{"$schema": "https://vega.github.io/schema/vega-lite/v6.json","description": "A simple pie chart with embedded data.","data": {"values": [{"category": 1, "value": 4',
  { press: 'ArrowRight' },
  ',{"category": 2, "value": 6',
  { press: 'ArrowRight' },
  ',{"category": 3, "value": 10',
  { press: 'ArrowRight' },
  ',{"category": 4, "value": 3',
  { press: 'ArrowRight' },
  ',{"category": 5, "value": 7',
  { press: 'ArrowRight' },
  ',{"category": 6, "value": 8',
  { press: 'ArrowRight' },
  ']',
  { press: 'ArrowRight' },
  ',"mark": "arc","encoding": {"theta": {"field": "value", "type": "quantitative"',
  { press: 'ArrowRight' },
  ',"color": {"field": "category", "type": "nominal"',
  { press: 'ArrowRight' },
  { press: 'ArrowRight' },
  { press: 'ArrowRight' },
  '{{/vegaLite',
  { press: 'End' },
];

const openMacroMenu = (page: Page) =>
  page.locator('[aria-haspopup="menu"]').last().click();
const selectMacro = (page: Page, name: string) =>
  page.getByRole('menuitem', { name }).click();
const selectDropdownMenuOption = (page: Page, option: string, exact = false) =>
  page
    .getByRole('listbox')
    .getByRole('option', { name: option, exact })
    .click();

/** Click the Template combobox button inside a dialog to open its dropdown. */
const openTemplateDropdown = (page: Page) =>
  page.getByRole('dialog').getByRole('combobox', { name: 'Template' }).click();

test.describe('Navigation', () => {
  test.beforeAll(async ({ resetProject }) => {
    await resetProject();
  });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/workspaces\//);
  });

  test('Create cards macro', async ({ page }) => {
    await page.getByTestId('createNewButton').click();
    await page
      .locator('.templateCard')
      .filter({ hasText: 'Page' })
      .first()
      .click();
    await page.getByTestId('confirmCreateButton').click();

    const createToast = page
      .getByRole('presentation')
      .filter({ hasText: t.createCardModal.success });
    await expect(createToast).toBeVisible();
    await createToast.getByTestId('notificationClose').click();
    await expect(createToast).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    // Rename the page via CardTitle inline edit
    await page.getByTestId('cardTitle').click();
    await page.getByTestId('cardTitleInput').fill('Create cards page');
    await page.getByTestId('cardTitleSaveButton').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    // Edit page content inline
    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');

    // Add "Create cards" macro for "All data types"
    await openMacroMenu(page);
    await selectMacro(page, 'Create cards');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Cancel' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').filter({ hasText: 'Create cards' }),
    ).toBeVisible();
    await openTemplateDropdown(page);
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'All data types' })
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .fill('Test Create All data types page');
    await page.getByRole('dialog').getByText('Insert macro').click();

    // Add "Create cards" macro for "Policy checks and notifications"
    await openMacroMenu(page);
    await selectMacro(page, 'Create cards');
    await openTemplateDropdown(page);
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'Policy checks and notifications' })
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .fill('Create Policy checks and notifications page');
    await page.getByRole('dialog').getByText('Insert macro').click();

    // Add "Create cards" macro for "Test denied operations"
    await openMacroMenu(page);
    await selectMacro(page, 'Create cards');
    await openTemplateDropdown(page);
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'Test denied operations' })
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .fill('Create Test denied operations page');
    await page.getByRole('dialog').getByText('Insert macro').click();

    // Add "Create cards" macro for "Page"
    await openMacroMenu(page);
    await selectMacro(page, 'Create cards');
    await openTemplateDropdown(page);
    await selectDropdownMenuOption(page, 'Page', true);
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .fill('Create empty page');
    await page.getByRole('dialog').getByText('Insert macro').click();

    // Add "Create cards" macro for "Page content"
    await openMacroMenu(page);
    await selectMacro(page, 'Create cards');
    await openTemplateDropdown(page);
    await selectDropdownMenuOption(page, 'Page content', true);
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .click();
    await page
      .getByRole('dialog')
      .getByPlaceholder('Enter button text')
      .fill('Create page content');
    await page.getByRole('dialog').getByText('Insert macro').click();

    // Save
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    // Verify macro — click "Test Create All data types page" button
    await page
      .locator('.doc')
      .locator('[type="button"]', {
        hasText: 'Test Create All data types page',
      })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', {
        level: 1,
        name: /^Test all data types of custom fields$/,
      }),
    ).toBeVisible();
  });

  test('Graph macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await page
      .locator('.doc')
      .locator('[type="button"]', {
        hasText: 'Create Policy checks and notifications page',
      })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', {
        level: 1,
        name: /^Test notifications and policy checks$/,
      }),
    ).toBeVisible();

    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');

    // Add Graph macro from toolbar
    await openMacroMenu(page);
    await selectMacro(page, 'Graph');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Cancel' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').filter({ hasText: 'Graph' }),
    ).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('combobox', { name: 'Graph model' })
      .click();
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'bat/graphModels/test1' })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('combobox', { name: 'Graph view' })
      .click();
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'bat/graphViews/test1' })
      .click();
    await page.getByRole('dialog').getByText('Insert macro').click();

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(
      page.locator('.doc .cyberismo-svg-wrapper [aria-label="fullscreen"]'),
    ).toBeVisible();
    await expect(
      page.locator('.doc .cyberismo-svg-wrapper [aria-label="download"]'),
    ).toBeVisible();
    await expect(
      page.locator('.doc .cyberismo-svg-wrapper').filter({
        hasText: 'Test notifications and policy checks',
      }),
    ).toBeVisible();
  });

  test('Image macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    const cardKey = page.url().split('/cards/')[1];

    await page.getByTestId('contextMenuButton').click();
    await page.getByRole('menuitem', { name: t.addAttachment }).click();

    await expect(
      page.getByRole('dialog').locator('h2', { hasText: t.addAttachment }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('button').first(),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: t.cancel }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').getByRole('button', { name: t.add }),
    ).toBeVisible();

    await page
      .getByTestId('fileUploadButton')
      .locator('input[type="file"]')
      .setInputFiles('./e2e/assets/cyberismo.png');
    await page.getByRole('dialog').getByRole('button', { name: t.add }).click();

    const attachToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Attachment(s) added successfully' });
    await expect(attachToast).toBeVisible();
    // Dismiss attachment toast before proceeding so it doesn't collide with save toast
    await attachToast.getByTestId('notificationClose').click();
    await expect(attachToast).toHaveCount(0);

    // Hover over attachment and insert to content
    await page.locator('span', { hasText: 'cyberismo.png' }).hover();
    await page.getByTestId('insertToContentButton').click();
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    // Create card for image macro using "Create Test denied operations page" button
    await page
      .locator('.doc')
      .locator('[type="button"]', {
        hasText: 'Create Test denied operations page',
      })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();

    await expect(
      page.getByRole('heading', { level: 1, name: /^Test denied operations$/ }),
    ).toBeVisible();

    await editPage(page);

    await typeIntoCodeMirror(page, [
      `{{#image`,
      { press: 'End' },
      `"fileName": "cyberismo.png","cardKey": "${cardKey}"`,
      `{{/image`,
      { press: 'End' },
    ]);

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(page.locator('.doc img[alt="cyberismo"]')).toBeVisible();
  });

  test('Include macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    const cardKey = page.url().split('/cards/')[1];

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create empty page' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    // First include macro: Include title = Include, Page titles = Normal
    await editPage(page);
    await openMacroMenu(page);
    await selectMacro(page, 'Include a card');

    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Cancel' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').filter({ hasText: 'Include a card' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('label', { hasText: 'Card' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('label', { hasText: 'Level offset' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('label', { hasText: 'Include title' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('label', { hasText: 'Page titles' }),
    ).toBeVisible();

    await page.getByPlaceholder('Select a card').click();
    await page
      .getByRole('listbox')
      .getByRole('option', {
        name: new RegExp(`Create cards page \\(${cardKey}\\)`),
      })
      .click();

    // Hover over the label SVG to verify tooltip
    await page.getByRole('dialog').locator('label svg').hover();
    await expect(
      page.getByRole('tooltip').filter({
        hasText:
          'An optional offset to adjust the heading levels of the included content. For example ',
      }),
    ).toBeVisible();

    await page.getByPlaceholder('+1').click();
    await page.getByPlaceholder('+1').fill('1');

    await page
      .getByRole('dialog')
      .locator('label', { hasText: 'Include title' })
      .click();
    await selectDropdownMenuOption(page, 'Include');

    await page
      .getByRole('dialog')
      .locator('label', { hasText: 'Page titles' })
      .click();
    await selectDropdownMenuOption(page, 'Normal');

    await page.getByRole('dialog').getByText('Insert macro').click();
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    // Verify included card content
    await expect(
      page.getByRole('heading', { level: 2, name: /^Create cards page$/ }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', { hasText: 'Create empty page' }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', {
        hasText: 'Create Test denied operations page',
      }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', {
        hasText: 'Create Policy checks and notifications page',
      }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', {
        hasText: 'Test Create All data types page',
      }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', { hasText: 'Create page content' }),
    ).toBeVisible();

    // Second include macro: Include title = Only, Page titles = Discrete
    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');

    await openMacroMenu(page);
    await selectMacro(page, 'Include a card');
    await page.getByPlaceholder('Select a card').click();
    await page
      .getByRole('listbox')
      .getByRole('option', {
        name: new RegExp(`Create cards page \\(${cardKey}\\)`),
      })
      .click();
    await page.getByPlaceholder('+1').click();
    await page.getByPlaceholder('+1').fill('2');
    await page
      .getByRole('dialog')
      .locator('label', { hasText: 'Include title' })
      .click();
    await selectDropdownMenuOption(page, 'Only');
    await page
      .getByRole('dialog')
      .locator('label', { hasText: 'Page titles' })
      .click();
    await selectDropdownMenuOption(page, 'Discrete');
    await page.getByRole('dialog').getByText('Insert macro').click();
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    // Verify discrete heading and no create buttons
    await expect(
      page.locator('h3.discrete', { hasText: 'Create cards page' }),
    ).toBeVisible();
    await expect(
      page.locator('.doc [type="button"]', { hasText: 'Create empty page' }),
    ).toHaveCount(0);

    // Third include macro: Include title = Exclude
    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');

    await openMacroMenu(page);
    await selectMacro(page, 'Include a card');
    await page.getByPlaceholder('Select a card').click();
    await page
      .getByRole('listbox')
      .getByRole('option', {
        name: new RegExp(`Create cards page \\(${cardKey}\\)`),
      })
      .click();
    await page.getByPlaceholder('+1').click();
    await page.getByPlaceholder('+1').fill('2');
    await page
      .getByRole('dialog')
      .locator('label', { hasText: 'Include title' })
      .click();
    await selectDropdownMenuOption(page, 'Exclude');
    await page.getByRole('dialog').getByText('Insert macro').click();
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    // Verify no headings, but create buttons are present
    await expect(page.locator('h3')).toHaveCount(0);
    await expect(
      page.locator('.doc [type="button"]', { hasText: 'Create empty page' }),
    ).toBeVisible();
  });

  test('Percentage macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create page content' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page content$/ }),
    ).toBeVisible();

    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await typeIntoCodeMirror(page, percentageMacro);

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(
      page.locator('.doc svg', { hasText: 'Work done' }),
    ).toBeVisible();
    await expect(page.locator('.doc svg', { hasText: '2%' })).toBeVisible();
    await expect(
      page.locator('.doc svg', { hasText: 'of Assets' }),
    ).toBeVisible();
    await expect(page.locator('.doc svg [stroke="blue"]')).toBeVisible();
  });

  test('Report macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create empty page' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    await editPage(page);
    await openMacroMenu(page);
    await selectMacro(page, 'Report');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Cancel' }),
    ).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('combobox', { name: 'Report' })
      .click();
    await page
      .getByRole('listbox')
      .getByRole('option', { name: 'bat/reports/test1' })
      .click();
    await page.getByRole('dialog').getByText('Insert macro').click();

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(
      page.locator('.doc .paragraph', { hasText: '* * * *' }),
    ).toBeVisible();
  });

  test('Score card macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create empty page' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await typeIntoCodeMirror(page, scoreCardMacro);

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(
      page.locator('.doc .card', { hasText: 'Security control adoption' }),
    ).toBeVisible();
    await expect(
      page
        .locator('.doc .card')
        .filter({ hasText: '30' })
        .filter({ hasText: '%' }),
    ).toBeVisible();
    await expect(
      page.locator('.doc .card', { hasText: 'In progress' }),
    ).toBeVisible();
  });

  test('Vega-Lite and Vega macros', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create empty page' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    await editPage(page);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.press('Delete');
    await typeIntoCodeMirror(page, vegaLiteMacro);

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(page.locator('.doc .vega-embed')).toBeVisible();
  });

  test('Xref macro', async ({ page }) => {
    await page.getByRole('tree').getByText('Create cards page').click();
    await expect(
      page.getByRole('heading', { level: 1, name: /^Create cards page$/ }),
    ).toBeVisible();

    const cardKey = page.url().split('/cards/')[1];

    await page
      .locator('.doc')
      .locator('[type="button"]', { hasText: 'Create empty page' })
      .click();

    const cardCreatedToast = page
      .getByRole('presentation')
      .filter({ hasText: 'Card created successfully' });
    await expect(cardCreatedToast).toBeVisible();
    await page.getByTestId('notificationClose').first().click();
    await expect(
      page
        .getByRole('presentation')
        .filter({ hasText: 'Card created successfully' }),
    ).toHaveCount(0);

    await expect(
      page.getByRole('heading', { level: 1, name: /^Untitled page$/ }),
    ).toBeVisible();

    await editPage(page);
    await openMacroMenu(page);
    await selectMacro(page, 'Cross reference');
    await expect(
      page.getByRole('dialog').getByRole('button', { name: 'Cancel' }),
    ).toBeVisible();
    await expect(
      page.getByRole('dialog').locator('label', { hasText: 'Card' }),
    ).toBeVisible();

    await page.getByPlaceholder('Select a card').click();
    await page
      .getByRole('listbox')
      .getByRole('option', {
        name: new RegExp(`Create cards page \\(${cardKey}\\)`),
      })
      .click();
    await page.getByRole('dialog').getByText('Insert macro').click();

    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(
      page.locator(`.doc [href="/cards/${cardKey}"]`, {
        hasText: 'Create cards page',
      }),
    ).toBeVisible();
  });
});

// The "All data types" card type carries a custom field of every data type.
test.describe('Field macro', () => {
  const fieldMacros = [
    'test/fieldTypes/shortText',
    'test/fieldTypes/longText',
    'test/fieldTypes/integer',
    'title',
    'workflowState',
  ]
    .map((field) => `{{#field}}"field": "${field}"{{/field}}`)
    .concat('{{#field}}"field": "shortText"{{/field}}')
    .join('\n\n');

  let cardPath = '';
  let cardApiPath = '';
  let seedContent = '';

  const bodyField = (page: Page, label: string) =>
    page.locator('.doc [data-cy="fieldMacro"]', { hasText: label });
  const panelField = (page: Page, field: string) =>
    page.locator(`[id="metadata-field-${field}"]`);

  // Every test finds this card with the macros in place, whatever ran before.
  test.beforeAll(async ({ resetProject, browser, backend }) => {
    await resetProject();
    const context = await browser.newContext({ baseURL: backend.baseURL });
    try {
      const listed = await context.request.get('/api/workspaces');
      const { prefix } = (
        (await listed.json()) as {
          projects: { prefix: string }[];
        }
      ).projects[0];
      const created = await context.request.post(
        `/api/workspaces/${prefix}/cards/root`,
        { data: { template: 'test/templates/allDataTypes' } },
      );
      expect(created.ok()).toBeTruthy();
      const [card] = (await created.json()) as { key: string }[];
      cardPath = `/workspaces/${prefix}/cards/${card.key}`;
      cardApiPath = `/api/workspaces/${prefix}/cards/${card.key}`;
      const selfXref = `{{#xref}}"cardKey": "${card.key}"{{/xref}}`;
      seedContent = `${fieldMacros}\n\n${selfXref}`;
      const patched = await context.request.put(`${cardApiPath}/content`, {
        data: { content: seedContent },
      });
      expect(patched.ok()).toBeTruthy();
    } finally {
      await context.close();
    }
  });

  test.beforeEach(async ({ page }) => {
    await page.goto(cardPath);
    await expect(page.getByTestId('metadataView')).toBeVisible();
  });

  test('authoring field macros renders editors and a bare name error', async ({
    page,
  }) => {
    await editPage(page);
    // The editor opens on the seeded macros; typing at the end works in every
    // browser, where fill() on CodeMirror does not.
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\n\nWritten in the editor');
    await page.getByTestId('contentSaveButton').click();
    await dismissSaveToast(page);

    await expect(page.locator('.doc')).toContainText('Written in the editor');
    await expect(page.locator('.doc [data-cy="fieldMacro"]')).toHaveCount(5);
    await expect(
      page.locator('.doc', { hasText: 'Macro Error' }),
    ).toContainText('use the full field name');
  });

  test('a body edit reaches the panel and a panel edit reaches the body', async ({
    page,
  }) => {
    const body = bodyField(page, 'Short text');
    await body.getByTestId('editableFieldRow').click();
    await body.getByRole('textbox').fill('From the body');
    await body.getByTestId('fieldSaveButton').click();
    await expect(panelField(page, 'test/fieldTypes/shortText')).toContainText(
      'From the body',
    );

    const panel = panelField(page, 'test/fieldTypes/integer');
    await panel.getByTestId('editableFieldRow').click();
    await panel.getByRole('spinbutton').fill('7');
    await panel.getByTestId('fieldSaveButton').click();
    await expect(bodyField(page, 'Integer')).toContainText('7');
  });

  test('open macros keep their drafts while another field saves', async ({
    page,
    browser,
    backend,
  }) => {
    const longText = bodyField(page, 'Long text');
    const shortText = bodyField(page, 'Short text');
    await longText.getByTestId('editableFieldRow').click();
    await shortText.getByTestId('editableFieldRow').click();
    await shortText.getByRole('textbox').fill('Unsaved draft');

    // A write by someone else refetches this card and its body.
    const bob = await browser.newContext({ baseURL: backend.baseURL });
    try {
      await bob.addCookies([
        { name: 'mock-user', value: 'bob', url: backend.baseURL },
      ]);
      const refetched = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          response.url().endsWith(`${cardApiPath}/content`),
      );
      const patched = await bob.request.patch(`${cardApiPath}/fields`, {
        data: { field: 'test/fieldTypes/integer', value: 8 },
      });
      expect(patched.ok()).toBeTruthy();
      await refetched;
    } finally {
      await bob.close();
    }

    await expect(bodyField(page, 'Integer')).toContainText('8');
    await expect(shortText.getByRole('textbox')).toHaveValue('Unsaved draft');
    await expect(longText.getByRole('textbox')).toBeVisible();
  });

  test('opening another macro saves the draft instead of discarding it', async ({
    page,
  }) => {
    const shortText = bodyField(page, 'Short text');
    const longText = bodyField(page, 'Long text');
    await shortText.getByTestId('editableFieldRow').click();
    await shortText.getByRole('textbox').fill('Saved on leaving');
    await longText.getByTestId('editableFieldRow').click();

    await expect(panelField(page, 'test/fieldTypes/shortText')).toContainText(
      'Saved on leaving',
    );
    await expect(shortText).toContainText('Saved on leaving');
    await expect(longText.getByRole('textbox')).toBeVisible();
  });

  test('a title edit in the body updates the tree and breadcrumbs', async ({
    page,
  }) => {
    const title = 'Renamed from the body';
    const body = bodyField(page, 'Title');
    await body.getByTestId('editableFieldRow').click();
    await body.getByRole('textbox').fill(title);
    await body.getByTestId('fieldSaveButton').click();

    await expect(
      page.getByRole('heading', { level: 1, name: title }),
    ).toBeVisible();
    await expect(page.getByRole('tree').getByText(title)).toBeVisible();
    await expect(
      page.locator('.breadcrumbs').getByRole('link', { name: title }),
    ).toBeVisible();
    await expect(
      page.locator(`.doc [href$="/cards/${cardPath.split('/').pop()}"]`),
    ).toContainText(title);
  });

  test('a transition in the body updates the header', async ({ page }) => {
    await page.locator('.doc [data-cy="stateSelectorButton"]').click();
    await page.getByRole('menuitem', { name: /Approve/ }).click();

    await expect(page.getByTestId('stateSelectorButton')).toHaveText([
      'Approved',
      'Approved',
    ]);
  });

  test('an inline value in a sentence is edited in a popover', async ({
    page,
  }) => {
    // Authoring is covered above; the sentence is seeded so typing braces
    // into CodeMirror (which auto-closes them) stays out of this test.
    await page.request.put(`${cardApiPath}/content`, {
      data: {
        content:
          'The short text reads {{#field}}"field": "test/fieldTypes/shortText", "display": "inline"{{/field}} today.',
      },
    });
    await page.reload();

    try {
      const sentence = page.locator('.doc p', {
        hasText: 'The short text reads',
      });
      await sentence.getByTestId('fieldMacroValue').click();
      const popover = page.getByTestId('fieldMacroPopover');
      await popover.getByRole('textbox').fill('Edited inline');
      await popover.getByTestId('fieldSaveButton').click();

      await expect(sentence).toContainText(
        'The short text reads Edited inline today.',
      );
      await expect(panelField(page, 'test/fieldTypes/shortText')).toContainText(
        'Edited inline',
      );
    } finally {
      // The other tests expect the seeded body.
      await page.request.put(`${cardApiPath}/content`, {
        data: { content: seedContent },
      });
    }
  });
});

test.describe('Create links macro', () => {
  const titles = ['Link host', 'Alpha target', 'Beta target', 'Gamma target'];
  const keys: Record<string, string> = {};
  let hostPath = '';

  test.beforeAll(async ({ resetProject, browser, backend }) => {
    await resetProject();
    const context = await browser.newContext({ baseURL: backend.baseURL });
    try {
      const listed = await context.request.get('/api/workspaces');
      const { prefix } = (
        (await listed.json()) as { projects: { prefix: string }[] }
      ).projects[0];
      for (const title of titles) {
        const created = await context.request.post(
          `/api/workspaces/${prefix}/cards/root`,
          { data: { template: 'test/templates/page' } },
        );
        expect(created.ok()).toBeTruthy();
        const [card] = (await created.json()) as { key: string }[];
        const patched = await context.request.patch(
          `/api/workspaces/${prefix}/cards/${card.key}/fields`,
          { data: { field: 'title', value: title } },
        );
        expect(patched.ok()).toBeTruthy();
        keys[title] = card.key;
      }
      hostPath = `/workspaces/${prefix}/cards/${keys['Link host']}`;
    } finally {
      await context.close();
    }
  });

  test('authors the macro, links two picked cards and stops offering them', async ({
    page,
  }) => {
    await page.goto(hostPath);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Link host' }),
    ).toBeVisible();

    // Author the macro through the toolbar
    await page.getByRole('button', { name: t.editContent }).click();
    await page
      .getByRole('button', { name: t.asciiDocEditor.toolbar.insertMacro })
      .click();
    await page
      .getByRole('menuitem', {
        name: t.asciiDocEditor.toolbar.macros.createLinks,
      })
      .click();
    const editor = page.getByRole('dialog', {
      name: t.asciiDocEditor.macros.createLinks.title,
    });
    const labels = t.asciiDocEditor.macros.createLinks;
    await editor.getByRole('combobox', { name: labels.linkTypeLabel }).click();
    await page.getByRole('option', { name: 'test/linkTypes/test' }).click();
    await editor
      .getByRole('textbox', { name: labels.buttonLabel })
      .fill('Link pages');
    await editor.getByRole('textbox', { name: labels.queryLabel }).click();
    // insertText sidesteps CodeMirror's bracket auto-closing
    await page.keyboard.insertText(
      'result(X) :- projectCard(X), field(X, "cardType", "test/cardTypes/page").\n' +
        'select(1, "results", "title").\n' +
        'select(1, "results", "cardType").',
    );
    await editor
      .getByRole('button', { name: t.asciiDocEditor.macros.insert })
      .click();
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', { name: t.save, exact: true }).click();
    await expect(page.getByText(t.saveCard.success)).toBeVisible();

    // Pick one target directly and another through the search
    const dialog = page.getByRole('dialog', { name: 'Link pages' });
    const candidate = (title: string) =>
      dialog.getByRole('checkbox', { name: `${title} (${keys[title]})` });
    await page.getByRole('button', { name: 'Link pages' }).click();
    await candidate('Alpha target').check();
    await dialog
      .getByRole('textbox', { name: t.createLinks.search })
      .fill('Beta');
    await candidate('Beta target').check();
    await dialog.getByRole('button', { name: t.createLinks.create }).click();

    await expect(
      page.getByText(t.createLink.success_other.replace('{{count}}', '2')),
    ).toBeVisible();
    await expect(dialog).toHaveCount(0);

    const linked = page.getByRole('region', { name: t.linkedCards });
    await linked.getByRole('button', { name: t.showMore }).click();
    await expect(
      linked.getByRole('link', { name: keys['Alpha target'] }),
    ).toBeVisible();
    await expect(
      linked.getByRole('link', { name: keys['Beta target'] }),
    ).toBeVisible();

    // Linked cards are no longer offered
    await page.getByRole('button', { name: 'Link pages' }).click();
    await expect(candidate('Gamma target')).toBeVisible();
    await expect(candidate('Alpha target')).toHaveCount(0);
  });
});

test.describe('Action macro', () => {
  let hostPath = '';

  test.beforeAll(async ({ resetProject, browser, backend }) => {
    await resetProject();
    const context = await browser.newContext({ baseURL: backend.baseURL });
    try {
      const listed = await context.request.get('/api/workspaces');
      const { prefix } = (
        (await listed.json()) as { projects: { prefix: string }[] }
      ).projects[0];
      const created = await context.request.post(
        `/api/workspaces/${prefix}/cards/root`,
        { data: { template: 'test/templates/page' } },
      );
      expect(created.ok()).toBeTruthy();
      const [card] = (await created.json()) as { key: string }[];
      const cardApiPath = `/api/workspaces/${prefix}/cards/${card.key}`;
      const patched = await context.request.patch(`${cardApiPath}/fields`, {
        data: { field: 'title', value: 'Action host' },
      });
      expect(patched.ok()).toBeTruthy();
      const put = await context.request.put(`${cardApiPath}/content`, {
        data: {
          content: '{{#report}}"name": "test/reports/actionTest"{{/report}}',
        },
      });
      expect(put.ok()).toBeTruthy();
      hostPath = `/workspaces/${prefix}/cards/${card.key}`;
    } finally {
      await context.close();
    }
  });

  const openHost = async (page: Page) => {
    await page.goto(hostPath);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Action host' }),
    ).toBeVisible();
  };

  test('clicking the button transitions the card and refreshes it', async ({
    page,
  }) => {
    await openHost(page);
    const state = page.getByTestId('stateSelectorButton');
    await expect(state).toHaveText('Draft');

    await page.locator('.doc').getByRole('button', { name: 'Approve' }).click();

    await expect(page.getByText(t.action.ran)).toBeVisible();
    await expect(state).toHaveText('Approved');
  });

  test('lists a created card as a link that opens it', async ({ page }) => {
    await openHost(page);

    await page
      .locator('.doc')
      .getByRole('button', { name: 'Add page' })
      .click();

    const toast = page.getByTestId('notification').filter({
      hasText: t.action.created_one.replace('{{count}}', '1'),
    });
    // A full page load would drop this marker
    await page.evaluate(() => {
      (window as unknown as { noReload: boolean }).noReload = true;
    });
    await toast.getByRole('link', { name: 'Untitled page' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Untitled page' }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { noReload?: boolean }).noReload,
      ),
    ).toBe(true);
    // The toast stays until it is closed
    await expect(toast).toBeVisible();
    await toast.getByTestId('notificationClose').click();
    await expect(toast).toHaveCount(0);
  });
});
