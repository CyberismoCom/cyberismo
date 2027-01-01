// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  CardNotFoundError,
  LogicInvalidError,
  LogicUnavailableError,
  type Workspace,
} from '@cyberismo/data-handler';
import { renderCard, type RenderedCard } from '../src/lib/render.js';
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

  test('lists a denied transition only among the denied operations', async () => {
    const project = await buildProject({
      cards: [{ title: 'Locked' }],
      calculations: {
        guard:
          'transitionDenied(C, "To Closed", "no closing") :- field(C, "title", "Locked").',
      },
    });
    try {
      const locked = await openTestWorkspace(project.path);
      const card = await renderCard(locked, project.keys[0]);

      const names = card.availableTransitions.map(({ name }) => name);
      expect(names).toContain('To In Progress');
      expect(names).not.toContain('To Closed');
      expect(card.deniedOperations.transitions).toEqual(['To Closed']);
    } finally {
      await project.cleanup();
    }
  });

  test('gives the card without query data when the logic programs have no answer', async () => {
    const project = await buildProject({
      cards: [{ title: 'Broken', content: 'Hello' }],
      calculations: { broken: ':- field(C, "title", "Broken").' },
    });
    try {
      const broken = await openTestWorkspace(project.path);
      const card = await renderCard(broken, project.keys[0]);

      expect(card).toMatchObject({
        key: project.keys[0],
        title: 'Broken',
        cardType: 'test/cardTypes/page',
        workflowState: 'Open',
        rawContent: 'Hello',
        availableTransitions: [],
        fields: [],
        deniedOperations: { transitions: [], editFields: [] },
      });
      expect(card.parsedContent).toContain('Hello');
      await expect(renderCard(broken, 'test_missing')).rejects.toBeInstanceOf(
        CardNotFoundError,
      );
    } finally {
      await project.cleanup();
    }
  });

  test('gives the card without query data on an error the query language reports', async () => {
    const project = await buildProject({
      cards: [{ title: 'Ordered', content: 'Hello' }],
      calculations: { order: 'orderBy("title").' },
    });
    try {
      const ordered = await openTestWorkspace(project.path);
      const card = await renderCard(ordered, project.keys[0]);

      expect(card).toMatchObject({
        key: project.keys[0],
        title: 'Ordered',
        rawContent: 'Hello',
        fields: [],
      });
      expect(card.parsedContent).toContain('Hello');
    } finally {
      await project.cleanup();
    }
  });

  test('reads the card and renders it from one snapshot when falling back', async () => {
    const project = await buildProject({
      cards: [{ title: 'Edited', content: 'Old' }],
    });
    try {
      const edited = await openTestWorkspace(project.path);
      const [key] = project.keys;
      vi.spyOn(edited.cards, 'view').mockRejectedValueOnce(
        new LogicInvalidError('broken'),
      );
      // A write starts once the details are read; it is started here, out
      // of the read's lock context.
      let detailsRead!: () => void;
      const read = new Promise<void>((resolve) => (detailsRead = resolve));
      const details = edited.cards.details.bind(edited.cards);
      vi.spyOn(edited.cards, 'details').mockImplementationOnce(
        async (...args) => {
          const card = await details(...args);
          detailsRead();
          return card;
        },
      );

      const rendering = renderCard(edited, key);
      await read;
      const write = edited.cards.edit(key, 'New');
      const card = await rendering;
      await write;

      expect(card.rawContent).toBe('Old');
      expect(card.parsedContent).toContain('Old');
      expect(card.parsedContent).not.toContain('New');
      expect((await edited.cards.details(key)).content).toBe('New');
    } finally {
      await project.cleanup();
    }
  });

  test.each([
    ['from the card view', false],
    ['from the details, when the card query fails', true],
  ])('gives the warnings of rendering the content %s', async (_, fallback) => {
    const project = await buildProject({
      cards: [{ title: 'Linking', content: 'See xref:test_gone.adoc[Gone].' }],
    });
    try {
      const linking = await openTestWorkspace(project.path);
      if (fallback) {
        vi.spyOn(linking.cards, 'view').mockRejectedValueOnce(
          new LogicInvalidError('broken'),
        );
      }

      const card = await renderCard(linking, project.keys[0]);

      expect(card.warnings).toEqual([
        expect.objectContaining({
          code: 'xref-unresolved',
          details: { cardKey: 'test_gone' },
        }),
      ]);
    } finally {
      await project.cleanup();
    }
  });

  test.each([
    ['the logic backend is unavailable', new LogicUnavailableError('closed')],
    ['the error is not a card query failure', new Error('disk failure')],
  ])('fails when %s, instead of falling back', async (_, failure) => {
    const view = vi.spyOn(ws.cards, 'view').mockRejectedValueOnce(failure);
    const details = vi.spyOn(ws.cards, 'details');
    try {
      await expect(renderCard(ws, 'decision_5')).rejects.toBe(failure);
      expect(details).not.toHaveBeenCalled();
    } finally {
      view.mockRestore();
      details.mockRestore();
    }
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
        outlined: {
          content:
            '{{#action}}"buttonLabel": "Go", "actions": [{{#quoted}}a.{{/quoted}}], "variant": "outlined"{{/action}}',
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

  test('keeps the variant of an action button in its source', async () => {
    const html = await show(
      '{{#report}}"name": "test/reports/outlined"{{/report}}',
    );
    expect(html).toContain(
      '{{#action}}"buttonLabel":"Go","actions":["a."],"variant":"outlined"{{/action}}',
    );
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
