// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';

import { projects } from '../cards/fixture.js';

const open = projects();

const REPORT = 'test/reports/titles';

// A project of a host card and two others, with a report listing every card's title.
async function project() {
  return open({
    reports: {
      titles: {
        query:
          'select("title").\nresult(C) :- projectCard(C).\norderBy("title", "ASC").',
        content: '{{#each results}}\n* {{this.title}}\n{{/each}}\n',
      },
      exported: {
        query:
          'select("title").\nresult(C) :- projectCard(C), exportedDocument.\norderBy("title", "ASC").',
        content: '{{#each results}}\n* {{this.title}}\n{{/each}}\n',
      },
    },
    cards: [
      { title: 'Host' },
      { title: 'Target card', content: 'Target words.' },
      { title: 'Other' },
    ],
  });
}

describe('text render', () => {
  it.each<[string, (keys: string[]) => string, string]>([
    [
      'report gives its rows',
      () => `{{#report}}"name": "${REPORT}"{{/report}}`,
      'Host\nOther\nTarget card',
    ],
    [
      'report runs in the exportedDocument context',
      () => '{{#report}}"name": "test/reports/exported"{{/report}}',
      'Host\nOther\nTarget card',
    ],
    [
      'include gives the card text with its title',
      (keys) => `{{#include}}"cardKey": "${keys[1]}"{{/include}}`,
      'Target card\nTarget words.',
    ],
    [
      'xref gives the target title',
      (keys) => `See {{#xref}}"cardKey": "${keys[1]}"{{/xref}}.`,
      'See Target card.',
    ],
    [
      'field gives the value as displayed',
      (keys) =>
        `{{#field}}"cardKey": "${keys[1]}", "field": "title", "showLabel": true{{/field}}`,
      'Title: Target card',
    ],
    [
      'scoreCard gives title, value with unit and legend',
      () =>
        '{{#scoreCard}}"title": "Risks", "value": 42, "unit": "open", "legend": "this week"{{/scoreCard}}',
      'Risks 42 open this week',
    ],
    [
      'percentage gives title, value with unit and legend',
      () =>
        '{{#percentage}}"title": "Done", "value": 60, "legend": "of tasks"{{/percentage}}',
      'Done 60% of tasks',
    ],
    [
      'graph gives nothing',
      () => '{{#graph}}"view": "test/graphViews/none"{{/graph}}',
      '',
    ],
    [
      'image gives nothing',
      () => '{{#image}}"fileName": "missing.png"{{/image}}',
      '',
    ],
    [
      'mermaid gives nothing',
      () => '{{#mermaid}}"code": "graph TD; A-->B"{{/mermaid}}',
      '',
    ],
    ['vega gives nothing', () => '{{#vega}}"spec": {}{{/vega}}', ''],
    [
      'vegaLite gives nothing',
      () => '{{#vegaLite}}"spec": {}{{/vegaLite}}',
      '',
    ],
    [
      'createCards gives nothing',
      () =>
        '{{#createCards}}"buttonLabel": "New", "template": "test/templates/none"{{/createCards}}',
      '',
    ],
    [
      'createLinks gives nothing',
      () =>
        '{{#createLinks}}"buttonLabel": "Link", "linkType": "test/linkTypes/none"{{/createLinks}}',
      '',
    ],
    [
      'action gives nothing',
      () => '{{#action}}"label": "Go", "logicProgram": ""{{/action}}',
      '',
    ],
  ])('%s', async (_, content, expected) => {
    const { ws, keys } = await project();
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      context: 'localApp',
      content: content(keys),
    });
    expect(rendered).toEqual({ content: expected, parts: {} });
  });

  it('gives the target title for an xref in the card text, and no card key', async () => {
    const { ws, keys } = await project();
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content: `Macro {{#xref}}"cardKey": "${keys[1]}"{{/xref}}, native xref:${keys[1]}.adoc[] and labelled xref:${keys[2]}.adoc[the other] and <<${keys[1]}>>.`,
    });
    expect(rendered.content).toBe(
      'Macro Target card, native Target card and labelled the other and Target card.',
    );
  });

  it('shows card titles literally', async () => {
    const { ws, keys } = await open({
      cards: [{ title: 'Host' }, { title: '[Draft] plan' }, { title: 'a | b' }],
    });
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content: `See {{#xref}}"cardKey": "${keys[1]}"{{/xref}}.\n\n|===\n|xref:${keys[2]}.adoc[] |next\n|===`,
    });
    expect(rendered.content).toBe('See [Draft] plan.\na | b next');
  });

  it('keeps a card title that reads as a Handlebars tag', async () => {
    const { ws, keys } = await open({
      cards: [{ title: 'Host' }, { title: 'Use {{name}}' }],
    });
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content: `See {{#xref}}"cardKey": "${keys[1]}"{{/xref}}.`,
    });
    expect(rendered.content).toBe('See Use {{name}}.');
  });

  it('leaves out mermaid blocks and mermaid source listings', async () => {
    const { ws, keys } = await project();
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content:
        'Before.\n\n[mermaid]\n----\ngraph TD; Alpha-->Beta\n----\n\n[source,mermaid]\n....\ngraph TD; Gamma-->Delta\n....\n\nAfter.',
    });
    expect(rendered.content).toBe('Before.\nAfter.');
  });

  it('gives a failing macro its error text, then the card text', async () => {
    const { ws, keys } = await project();
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content:
        '{{#report}}"name": "test/reports/missing"{{/report}}\n\nOwn words.',
    });
    expect(rendered.content).toContain(
      "Report 'test/reports/missing' does not exist in the project.\nOwn words.",
    );
  });

  it('includes a card only once, also in a cycle', async () => {
    const { ws, keys } = await project();
    const include = (key: string) =>
      `{{#include}}"cardKey": "${key}", "title": "exclude"{{/include}}`;
    await ws.cards.edit(keys[1], `In one. ${include(keys[2])}`);
    await ws.cards.edit(keys[2], `In two. ${include(keys[1])}`);
    await ws.cards.edit(
      keys[0],
      `In host.\n\n${include(keys[1])}\n\n${include(keys[2])}\n\n${include(keys[0])}`,
    );
    const rendered = await ws.render.card(keys[0], { mode: 'text' });
    expect(rendered.content).toBe('In host.\nIn one.\nIn two.');
  });

  it('shows the text of a card included before with its title only', async () => {
    const { ws, keys } = await project();
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content: `{{#include}}"cardKey": "${keys[1]}", "title": "only"{{/include}}\n\n{{#include}}"cardKey": "${keys[1]}", "title": "exclude"{{/include}}`,
    });
    expect(rendered.content).toBe('Target card\nTarget words.');
  });

  it('shows the text of a card included before in a macro parameter', async () => {
    const { ws, keys } = await project();
    const escaped = `{{#include}}"cardKey": "${keys[1]}", "title": "exclude", "escape": "json", "whitespace": "trim"{{/include}}`;
    const rendered = await ws.render.card(keys[0], {
      mode: 'text',
      content: `{{#mermaid}}"code": "${escaped}"{{/mermaid}}\n\n{{#include}}"cardKey": "${keys[1]}", "title": "exclude"{{/include}}`,
    });
    expect(rendered.content).toBe('Target words.');
  });

  it('includes at most 10 deep', async () => {
    const { ws, keys } = await open({
      cards: Array.from({ length: 12 }, (_, i) => ({ title: `Card ${i}` })),
    });
    for (const [i, key] of keys.entries()) {
      const next = keys[i + 1];
      await ws.cards.edit(
        key,
        `Level ${i}.${next ? `\n\n{{#include}}"cardKey": "${next}", "title": "exclude"{{/include}}` : ''}`,
      );
    }
    const rendered = await ws.render.card(keys[0], { mode: 'text' });
    expect(rendered.content).toBe(
      Array.from({ length: 11 }, (_, i) => `Level ${i}.`).join('\n'),
    );
  });
});
