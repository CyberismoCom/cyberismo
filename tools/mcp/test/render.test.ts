// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type Workspace } from '@cyberismo/data-handler';
import type { QueryResult } from '@cyberismo/model';
import {
  renderCard,
  getCardTree,
  transformFields,
  type RenderedCard,
} from '../src/lib/render.js';
import { testDataPath } from './test-utils.js';
import { openTestWorkspace } from './helpers/open-test-workspace.js';
import {
  buildProject,
  type BuiltProject,
} from '../../data-handler/test/helpers/project-builder.js';

let ws: Workspace;
let renderedCard: RenderedCard;

// Fixes weird issue with asciidoctor
beforeAll(async () => {
  process.argv = [];
  ws = await openTestWorkspace(testDataPath);
  renderedCard = await renderCard(ws, 'decision_5');
});

describe('renderCard', () => {
  test('returns card with correct key and basic fields', () => {
    expect(renderedCard.key).toBe('decision_5');
    expect(renderedCard.title).toBeDefined();
    expect(renderedCard.cardType).toBeDefined();
    expect(renderedCard.cardTypeDisplayName).toBeDefined();
    expect(renderedCard.rawContent).toBeDefined();
    expect(renderedCard.parsedContent).toBeDefined();
  });

  test('includes workflow state and transitions', () => {
    expect(renderedCard.workflowState).toBeDefined();
    expect(Array.isArray(renderedCard.availableTransitions)).toBe(true);
    for (const transition of renderedCard.availableTransitions) {
      expect(transition.name).toBeDefined();
      expect(transition.toState).toBeDefined();
    }
  });

  test('includes fields with metadata, hidden ones without visibility', async () => {
    const card = await renderCard(ws, 'decision_6');
    const cardType = await ws.resources.show(card.cardType, 'cardTypes');
    const shown = [
      ...cardType.alwaysVisibleFields,
      ...(cardType.optionallyVisibleFields ?? []),
    ];
    expect(card.fields.some((f) => !shown.includes(f.key))).toBe(true);
    for (const field of card.fields) {
      expect(field.key).toBeDefined();
      expect(field.dataType).toBeDefined();
      expect(typeof field.isCalculated).toBe('boolean');
      expect(typeof field.isEditable).toBe('boolean');
      if (shown.includes(field.key)) {
        expect(['always', 'optional']).toContain(field.visibility);
      } else {
        expect(field.visibility).toBeUndefined();
      }
    }
  });

  test('includes denied operations with correct types', () => {
    expect(Array.isArray(renderedCard.deniedOperations.transitions)).toBe(true);
    expect(Array.isArray(renderedCard.deniedOperations.editFields)).toBe(true);
    expect(typeof renderedCard.deniedOperations.move).toBe('boolean');
    expect(typeof renderedCard.deniedOperations.delete).toBe('boolean');
    expect(typeof renderedCard.deniedOperations.editContent).toBe('boolean');
  });

  test('includes arrays for links, notifications, labels, children', () => {
    expect(Array.isArray(renderedCard.links)).toBe(true);
    expect(Array.isArray(renderedCard.notifications)).toBe(true);
    expect(Array.isArray(renderedCard.labels)).toBe(true);
    expect(Array.isArray(renderedCard.children)).toBe(true);
  });

  test('throws for invalid card key', async () => {
    await expect(renderCard(ws, 'invalid_key')).rejects.toThrow();
  });

  test('raw mode skips macro evaluation and transitions', async () => {
    const card = await renderCard(ws, 'decision_5', { raw: true });

    expect(card.key).toBe('decision_5');
    expect(card.rawContent).toBeDefined();
    // Raw mode should return empty transitions (no async work)
    expect(card.availableTransitions).toEqual([]);
  });
});

describe('transformFields', () => {
  function makeField(
    overrides: Partial<QueryResult<'card'>['fields'][number]>,
  ): QueryResult<'card'>['fields'][number] {
    return {
      key: 'testField',
      index: 0,
      fieldDisplayName: 'Test Field',
      fieldDescription: '',
      dataType: 'shortText',
      value: 'value',
      isCalculated: false,
      isOverridable: false,
      visibility: 'always',
      enumValues: [],
      ...overrides,
    };
  }

  test('overridable calculated field is editable', () => {
    const [field] = transformFields(
      [
        makeField({
          isCalculated: true,
          isOverridable: true,
          calculatedValue: 'auto-value',
        }),
      ],
      [],
    );
    expect(field.isEditable).toBe(true);
    expect(field.isOverridable).toBe(true);
    expect(field.calculatedValue).toBe('auto-value');
  });

  test('non-overridable calculated field is not editable', () => {
    const [field] = transformFields(
      [makeField({ isCalculated: true, isOverridable: false })],
      [],
    );
    expect(field.isEditable).toBe(false);
  });

  test('overridable calculated field denied by policy is not editable', () => {
    const [field] = transformFields(
      [
        makeField({
          key: 'testField',
          isCalculated: true,
          isOverridable: true,
        }),
      ],
      [{ fieldName: 'testField', errorMessage: 'denied' }],
    );
    expect(field.isEditable).toBe(false);
  });
});

describe('getCardTree', () => {
  test('returns non-empty card tree with key and title', async () => {
    const tree = (await getCardTree(ws)) as Array<{
      key: string;
      title: string;
    }>;

    expect(Array.isArray(tree)).toBe(true);
    expect(tree.length).toBeGreaterThan(0);
    expect(tree[0].key).toBeDefined();
    expect(tree[0].title).toBeDefined();
  });
});

describe('renderCard shows each content part as its source', () => {
  let project: BuiltProject;
  let parts: Workspace;
  let host: string;

  beforeAll(async () => {
    project = await buildProject({
      cards: [{ title: 'Host' }],
      reports: {
        buttons: {
          content:
            '{{#action}}"buttonLabel": "Go", "actions": [{{#quoted}}a.{{/quoted}}]{{/action}}',
        },
      },
    });
    [host] = project.keys;
    parts = await openTestWorkspace(project.path);
  });

  afterAll(async () => {
    await project?.cleanup();
  });

  const show = async (content: string) => {
    await parts.cards.edit(host, content);
    return (await renderCard(parts, host)).parsedContent;
  };

  test('shows a field macro as its source with resolved options', async () => {
    const html = await show(
      'Title: {{#field}}"field": "title", "display": "inline"{{/field}}\n\n{{#field}}"field": "title"{{/field}}',
    );
    expect(html).toContain(
      `{{#field}}"cardKey":"${host}","field":"title","showLabel":false,"display":"inline"{{/field}}`,
    );
    expect(html).toContain(
      `{{#field}}"cardKey":"${host}","field":"title","showLabel":true,"display":"row"{{/field}}`,
    );
    expect(html).not.toMatch(/cyberismo-part:/);
  });

  test('shows an action button as the action macro source', async () => {
    const html = await show(
      '{{#report}}"name": "test/reports/buttons"{{/report}}',
    );
    expect(html).toContain(
      '{{#action}}"buttonLabel":"Go","actions":["a."]{{/action}}',
    );
    expect(html).not.toContain(host);
  });

  test('escapes the source', async () => {
    const html = await show(
      '{{#createCards}}"buttonLabel": "<b>&</b>", "template": "x"{{/createCards}}',
    );
    expect(html).toContain('"buttonLabel":"&lt;b&gt;&amp;&lt;/b&gt;"');
    expect(html).not.toContain('<b>');
  });

  test('shows nothing for a made-up reference', async () => {
    const made = 'ab'.repeat(32);
    const html = await show(
      `Before cyberismo-part:${made}[] after\n\ncyberismo-part::${made}[]`,
    );
    expect(html).toContain('<p>Before  after</p>');
    expect(html).not.toContain(made);
    expect(html).not.toContain('cyberismo-part');
  });
});
