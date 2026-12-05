// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Setup script for e2e tests.
 * Creates the test project before the backend starts, so that
 * CommandManager can eagerly initialize with the project path.
 */

import { execSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  cpSync,
} from 'node:fs';
import { join } from 'node:path';

const tmpPath = join(import.meta.dirname, '..', '..', '..', '.tmp');
const batPath = join(tmpPath, 'cyberismo-bat');
const cli = `node ${join(import.meta.dirname, '..', '..', 'cli', 'bin', 'run')}`;

const graphModelPath = `${batPath}/.cards/local/graphModels/test1/model.lp`;
const graphViewPath = `${batPath}/.cards/local/graphViews/test1/view.lp.hbs`;
const reportPath = `${batPath}/.cards/local/reports/test1/query.lp.hbs`;
const hiddenCalculationPath = `${batPath}/.cards/local/calculations/hidden/calculation.lp`;
const inheritedCalculationPath = `${batPath}/.cards/local/calculations/inherited/calculation.lp`;

const graphModelContent =
  'view(Child) :- view(Parent), parent(Child, Parent).node(Card) :- card(Card), view(Card).attr(node, Card, "label", Title) :- node(Card), field(Card, "title", Title).attr(node, Card, "shape", "Box") :- node(Card).edge((Parent, Child)) :- parent(Child, Parent), view(Child), view(Parent).';
const graphViewContent = 'view({{cardKey}}).';
const reportContent =
  'selectAll.result(CardType) :-field(Card, "cardType", CardType).';

console.log('Setting up e2e test project...');

rmSync(batPath, {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100,
});

if (!existsSync(tmpPath)) {
  mkdirSync(tmpPath, { recursive: true });
}

execSync(
  [
    `cd ${tmpPath}`,
    `${cli} create project "Basic Acceptance Test" bat cyberismo-bat --skipModuleImport`,
    'cd cyberismo-bat',
    `${cli} import module ../../module-test`,
    `${cli} create card test/templates/pageContent`,
    `${cli} create graphModel test1`,
    `${cli} create graphView test1`,
    `${cli} create report test1`,
    `${cli} create template page`,
    `${cli} create template checks`,
    `${cli} create calculation hidden`,
    `${cli} create calculation inherited`,
  ].join(' && '),
  { stdio: 'inherit' },
);

// Add a card to bat/templates/page and capture its generated key so the e2e
// test can navigate to it directly. A second sibling is added to the same
// template so the move dialog keeps the source's parent template visible
// (the dialog filters out empty templates when their only card is the
// source being moved).
// The captured card uses the allDataTypes card type so the e2e suite can
// verify that custom metadata fields are editable in the template card editor.
const addCardOutput = execSync(
  `${cli} add card bat/templates/page test/cardTypes/allDataTypes`,
  { cwd: batPath, encoding: 'utf8' },
);
process.stdout.write(addCardOutput);
const cardKeyMatch = addCardOutput.match(/bat_[a-z0-9]+/);
if (!cardKeyMatch) {
  throw new Error(
    `Could not parse template card key from CLI output: ${addCardOutput}`,
  );
}
const localTemplateCardKey = cardKeyMatch[0];
execSync(`${cli} add card bat/templates/page test/cardTypes/page`, {
  cwd: batPath,
  stdio: 'inherit',
});
execSync(`${cli} add card bat/templates/checks test/cardTypes/page`, {
  cwd: batPath,
  stdio: 'inherit',
});

writeFileSync(graphModelPath, graphModelContent);
writeFileSync(graphViewPath, graphViewContent);
writeFileSync(reportPath, reportContent);
// Cards titled 'Hidden note' are hidden from the tree view; createExportCards
// in the e2e helpers adds one.
appendFileSync(
  hiddenCalculationPath,
  '\nhiddenInTreeView(Card) :- field(Card, "title", "Hidden note").\n',
);
// A card's a+b is its parent's integer, so a write to the parent changes a
// value shown on the child. Root cards, which the other tests use, have none.
appendFileSync(
  inheritedCalculationPath,
  '\nfieldCalculated(Card, "test/fieldTypes/aPlusB", Value) :- parent(Card, Parent), card(Parent), field(Parent, "test/fieldTypes/integer", Value).\n',
);

const e2eFixturesDir = join(import.meta.dirname, '..', 'e2e', 'assets');
if (!existsSync(e2eFixturesDir)) {
  mkdirSync(e2eFixturesDir, { recursive: true });
}
writeFileSync(
  join(e2eFixturesDir, 'e2e-keys.json'),
  JSON.stringify({ localTemplateCardKey }, null, 2),
);

// Changesets need the project in a git repository with a commit: the test
// project gets a repository of its own, which the golden snapshot and each
// worker's copy keep. The commit does not depend on the user's git settings.
execSync(
  [
    'git init --quiet',
    'git add --all',
    'git -c user.name="Cyberismo e2e" -c user.email=e2e@example.invalid -c commit.gpgsign=false commit --quiet --no-verify -m "Set up the e2e test project"',
  ].join(' && '),
  { cwd: batPath, stdio: 'inherit' },
);

console.log('E2e test project created successfully.');

const goldenPath = `${batPath}.golden`;
rmSync(goldenPath, {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100,
});
cpSync(batPath, goldenPath, { recursive: true });
console.log(`Golden snapshot written to ${goldenPath}.`);
