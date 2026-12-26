// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { expect, it, describe, beforeAll, afterAll, afterEach } from 'vitest';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';

const execAsync = promisify(exec);

// CLI command to use. Defaults to running bin/run directly (no global install needed).
// Set CYBERISMO_GLOBAL_CLI=true for CI environments where `cyberismo` is on PATH.
const cli = process.env.CYBERISMO_GLOBAL_CLI
  ? 'cyberismo'
  : `node ${join(import.meta.dirname, '..', 'bin', 'run')}`;

const tmpPath = '../../.tmp';
const moduleTestPath = '../../module-test';
const cliPath = `${tmpPath}/cyberismo-cli`;

let pageCardKey = '';
let decisionCardKey = '';
let newPageCardKey = '';

describe('Cli BAT test', function () {
  afterAll(() => {
    rmSync(cliPath, { recursive: true, force: true });
    return true;
  });
  beforeAll(() => {
    // Clean any leftover state from interrupted runs
    rmSync(cliPath, { recursive: true, force: true });
    mkdirSync(cliPath, { recursive: true });
  });
  it('Check version', async () => {
    const { stdout } = await execAsync(`${cli} --version`);
    console.log(stdout);
    // Expect two lines: binary version and schema version
    const lines = stdout.trim().split('\n');
    expect(lines.length).toBe(2);
    // First line: cyberismo version: <int>.<int>.<int>
    const binaryVersionMatch = lines[0].match(
      /cyberismo version: (\d+\.\d+\.\d+)/,
    );
    expect(binaryVersionMatch).not.toBeNull();
    // Second line: Schema version: <int>
    const schemaVersionMatch = lines[1].match(/Schema version: (\d+)/);
    expect(schemaVersionMatch).not.toBeNull();
  });
  it('Validate test-module', async () => {
    const { stdout } = await execAsync(
      `cd ${moduleTestPath} && ${cli} validate`,
    );
    // If test is about to fail, show the all of the errors in the log.
    if (!stdout.includes('Project structure validated')) {
      console.log(stdout);
    }
    expect(stdout).toContain('Project structure validated');
  });
  it('Create and validate new project', async () => {
    const { stdout } = await execAsync(
      `cd ${tmpPath} && ${cli} create project "CLI Basic Acceptance Test" bat cyberismo-cli --skipModuleImport && cd cyberismo-cli && ${cli} validate`,
    );
    expect(stdout).toContain('Project structure validated');
  });
  it('Import test-module', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && cp -r ${moduleTestPath} module-test && ${cli} import module ./module-test && ${cli} validate`,
    );
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a page', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create card test/templates/page && ${cli} validate`,
    );
    expect(stdout).toContain('Created cards');
    expect(stdout).toContain('Project structure validated');
    pageCardKey = stdout.substring(16, 28);
  });
  it('Create a label from outside the project with -p', async () => {
    const { stdout } = await execAsync(
      `cd ${tmpPath} && ${cli} create label ${pageCardKey} foo -p cyberismo-cli`,
    );
    expect(stdout).toContain('Done');
    const shown = await execAsync(
      `cd ${cliPath} && ${cli} show card ${pageCardKey}`,
    );
    expect(shown.stdout).toMatch(/"labels": \[\s*"foo"\s*\]/);
  });
  it('Create a page as a child of the page', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create card test/templates/page ${pageCardKey} && ${cli} validate`,
    );
    expect(stdout).toContain('Created cards');
    expect(stdout).toContain('Project structure validated');
    decisionCardKey = stdout.substring(16, 28);
  });
  it('Approve the page in its workflow', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} transition ${pageCardKey} Approve && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Approving a card cascades transition side effects to its descendants', async () => {
    const created = await execAsync(
      `cd ${cliPath} && ${cli} create card test/templates/sideEffects && ${cli} validate`,
    );
    expect(created.stdout).toContain('Created cards');
    expect(created.stdout).toContain('Project structure validated');
    // Template root card comes first in createCard's output.
    const [parent, ...descendants] =
      created.stdout.match(/bat_[a-z0-9]+/g) ?? [];
    expect(descendants.length).toBe(2);

    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} transition ${parent} Approve && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
    for (const key of descendants) {
      const shown = await execAsync(`cd ${cliPath} && ${cli} show card ${key}`);
      expect(shown.stdout).toContain('"workflowState": "Approved"');
    }
  });
  it('Create a new workflow', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create workflow workflowTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a new cardtype that uses the new workflow', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create cardType cardTypeTest bat/workflows/workflowTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a new fieldtype', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create fieldType fieldTypeTest number && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a new linktype', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create linkType linkTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a new template', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create template templateTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Add a card of the new cardtype to the newly created template', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} add card bat/templates/templateTest bat/cardTypes/cardTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('was added to the template');
    expect(stdout).toContain('Project structure validated');
  });
  it('Create a card from the new template', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create card bat/templates/templateTest && ${cli} validate`,
    );
    expect(stdout).toContain('Created cards');
    expect(stdout).toContain('Project structure validated');
    newPageCardKey = stdout.substring(16, 28);
  });
  it('Add an attachment to a card', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && cp ../../tools/cli/test/cyberismo.png ./cyberismo.png && ${cli} create attachment ${newPageCardKey} ./cyberismo.png && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Add a link (of the new linktype) between two cards', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} create link ${pageCardKey} ${newPageCardKey} bat/linkTypes/linkTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Move a card', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} move ${decisionCardKey} ${newPageCardKey} && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Change the rank of a card', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} rank card ${pageCardKey} ${newPageCardKey} && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Export the static documentation site', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} export adoc ${newPageCardKey} && ${cli} validate`,
    );
    expect(stdout).toContain('Project structure validated');
    expect(stdout).toContain('Creating output file');
  });
  it('Export a PDF document', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} export pdf ./test.pdf ${newPageCardKey} -r -t "Test Doc" -n "BAT" -d 2024-01-01 --doc-version 1.0.0 -m "Initial version" && ${cli} validate`,
    );
    // If test is about to fail, show the all of the errors in the log.
    if (!stdout.includes('Content exported as PDF to ./test.pdf')) {
      console.log(stdout);
    }
    expect(stdout).toContain('Content exported as PDF to ./test.pdf');
    expect(stdout).toContain('Project structure validated');
  });
  it('Export static site and preview it', async () => {
    const outputDir = 'out';
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} export site ${outputDir} && ${cli} validate`,
    );
    expect(stdout).toContain('Exported site to');
    expect(stdout).toContain(
      `Run 'cyberismo preview ${outputDir}' to view the site`,
    );
    expect(stdout).toContain('Project structure validated');
    rmSync(`${cliPath}/${outputDir}`, { recursive: true, force: true });
  });
  it('Test calc run with tree query', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && cp ../../tools/cli/test/tree.lp ./tree.lp && ${cli} calc run ./tree.lp && ${cli} validate`,
    );
    expect(stdout).toContain(decisionCardKey);
    expect(stdout).toContain(pageCardKey);
    expect(stdout).toContain(newPageCardKey);
    expect(stdout).toContain('Project structure validated');
  });
  it('calc run defaults to the commandLine context', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && cp ../../tools/cli/test/context.lp ./context.lp && ${cli} calc run ./context.lp`,
    );
    expect(stdout).toContain(pageCardKey);
  });
  it('Remove the attachment', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove attachment ${newPageCardKey} cyberismo.png && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Rename the project', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} rename cli && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
    pageCardKey = pageCardKey.replace('bat', 'cli');
    decisionCardKey = decisionCardKey.replace('bat', 'cli');
    newPageCardKey = newPageCardKey.replace('bat', 'cli');
  });
  it('Remove the link', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove link ${pageCardKey} ${newPageCardKey} cli/linkTypes/linkTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Remove all cards of the new cardtype', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove card ${newPageCardKey} && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Remove the template', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove template cli/templates/templateTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Remove the cardtype', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove cardType cli/cardTypes/cardTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Remove the workflow', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove workflow cli/workflows/workflowTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Remove the linktype', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} remove linkType cli/linkTypes/linkTypeTest && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Add default hub and remove it', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} add hub default && ${cli} remove hub default && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Version and publish', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && git init && git add -A && git -c user.name=Test -c user.email=test@test.com commit -m "init" && ${cli} --autocommit create version patch && ${cli} publish --dry-run`,
    );
    expect(stdout).toContain('Bumped to v1.0.0');
    expect(stdout).toContain(
      "Would publish v1.0.0 (create tag and push to remote 'origin')",
    );
  });
  it('Clean dry-run', async () => {
    // Runs against a copy: a regressed --dry-run would write, and the tracked
    // module-test fixture must not be the thing it writes to.
    const dormantCard =
      '.cards/local/templates/allDataTypes/c/test_y4i5enly/index.json';
    const before = readFileSync(join(moduleTestPath, dormantCard), 'utf-8');
    const { stdout } = await execAsync(
      `cd ${cliPath} && cp -r ${moduleTestPath} clean-fixture && cd clean-fixture && ${cli} clean --dry-run`,
    );
    expect(stdout).toContain('(null-value)');
    expect(stdout).toContain('Would remove');
    expect(
      readFileSync(join(cliPath, 'clean-fixture', dormantCard), 'utf-8'),
    ).toBe(before);
  });
  it('Add default hub and check hub version', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} add hub default && ${cli} fetch hubs && ${cli} validate`,
    );
    expect(stdout).toContain('Done');
    expect(stdout).toContain('Project structure validated');
  });
  it('Install skill discovery bootstrap (claude target)', async () => {
    const { stdout } = await execAsync(
      `cd ${cliPath} && ${cli} install-skills`,
    );
    expect(stdout).toContain('Installed skill discovery');
    expect(stdout).toContain('.claude/skills/dynamic-skill-discovery/SKILL.md');
    expect(existsSync(join(cliPath, '.mcp.json'))).toBe(true);
    expect(
      existsSync(
        join(cliPath, '.claude/skills/dynamic-skill-discovery/SKILL.md'),
      ),
    ).toBe(true);
  });
}, 100000);

describe('Module command namespace', function () {
  const modulePath = `${tmpPath}/cyberismo-cli-module`;

  afterAll(() => {
    rmSync(modulePath, { recursive: true, force: true });
  });
  beforeAll(async () => {
    rmSync(modulePath, { recursive: true, force: true });
    await execAsync(
      `cd ${tmpPath} && ${cli} create project "Module Namespace Test" mns cyberismo-cli-module --skipModuleImport && cd cyberismo-cli-module && cp -r ${moduleTestPath} module-test`,
    );
  }, 100000);

  it('deprecated spellings are hidden from help', async () => {
    const help = await execAsync(`${cli} --help`);
    expect(help.stdout).toMatch(
      /^\s*module\s+Manage the modules of the project/m,
    );
    expect(help.stdout).not.toContain('update-modules');
    expect(help.stdout).not.toContain('check-updates');
    const importHelp = await execAsync(`${cli} import --help`);
    expect(importHelp.stdout).not.toMatch(/^\s*module /m);
    const removeHelp = await execAsync(`${cli} remove --help`);
    expect(removeHelp.stdout).not.toContain("'module'");
    const showHelp = await execAsync(`${cli} show --help`);
    const showTypes = showHelp.stdout.split('details can be seen from:')[1];
    expect(showTypes).toBeDefined();
    expect(showTypes.split('typeDetail')[0]).not.toMatch(/\bmodules\b/);
  });

  it('module install, list, update and remove round-trip', async () => {
    const install = await execAsync(
      `cd ${modulePath} && ${cli} module install ./module-test && ${cli} validate`,
    );
    expect(install.stdout).toContain('Done');
    expect(install.stdout).toContain('Project structure validated');

    const list = await execAsync(`cd ${modulePath} && ${cli} module list`);
    expect(list.stdout).toContain('"name": "test"');

    const listFromOutside = await execAsync(
      `cd ${tmpPath} && ${cli} module list -p cyberismo-cli-module`,
    );
    expect(listFromOutside.stdout).toContain('"name": "test"');

    const update = await execAsync(
      `cd ${modulePath} && ${cli} module update && ${cli} validate`,
    );
    expect(update.stdout).toContain('Done');
    expect(update.stdout).toContain('Project structure validated');

    const remove = await execAsync(
      `cd ${modulePath} && ${cli} module remove test && ${cli} validate`,
    );
    expect(remove.stdout).toContain('Done');
    expect(remove.stdout).toContain('Project structure validated');

    for (const result of [install, list, listFromOutside, update, remove]) {
      expect(result.stderr).not.toContain('deprecated');
    }
  });

  it('deprecated spellings still work and warn on stderr', async () => {
    const { stdout, stderr } = await execAsync(
      `cd ${modulePath} && ${cli} show modules`,
    );
    expect(stdout).toContain('[]');
    expect(stderr).toContain(
      "'cyberismo show modules' is deprecated. Use 'cyberismo module list'",
    );
  });
}, 100000);

describe('Module update --dry-run', function () {
  const projectPath = `${tmpPath}/cyberismo-cli-dry-run`;
  const run = (args: string) =>
    execAsync(`cd ${projectPath} && ${cli} ${args}`);

  afterAll(() => {
    rmSync(projectPath, { recursive: true, force: true });
  });
  beforeAll(async () => {
    rmSync(projectPath, { recursive: true, force: true });
    await execAsync(
      `cd ${tmpPath} && ${cli} create project "Dry Run Test" drt cyberismo-cli-dry-run --skipModuleImport`,
    );
  }, 100000);

  it('prints the plan; check-updates is the same, deprecated', async () => {
    await execAsync(
      `cp -r ${moduleTestPath} ${projectPath}/module-test && cd ${projectPath} && ${cli} module install ./module-test`,
    );
    const dry = await run('module update --dry-run');
    expect(dry.stdout).toContain('test    (unversioned)  refetched');
    expect(dry.stdout).toMatch(/run the same command without --dry-run\.$/m);
    expect(dry.stderr).not.toContain('deprecated');

    const alias = await run('check-updates');
    expect(alias.stdout).toBe(dry.stdout);
    expect(alias.stderr).toContain(
      "'cyberismo check-updates' is deprecated. Use 'cyberismo module update --dry-run'",
    );
  });
}, 100000);

describe('Logging', function () {
  const states: string[] = [];
  afterEach(() => {
    for (const state of states.splice(0)) {
      rmSync(state, { recursive: true, force: true });
    }
  });

  // A state folder of its own, so the test reads only its own records.
  const runLogged = (args: string) => {
    const state = mkdtempSync(join(tmpdir(), 'cyberismo-cli-log-'));
    states.push(state);
    const env = {
      ...process.env,
      XDG_STATE_HOME: state,
      LOCALAPPDATA: state,
      ...(process.platform === 'darwin' ? { HOME: state } : {}),
    };
    return execAsync(`${cli} ${args}`, { env }).then(
      (result) => ({ ...result, state, failed: false }),
      (error) => ({ ...error, state, failed: true }),
    );
  };
  const logRecords = (state: string) => {
    const file = readdirSync(state, { recursive: true, encoding: 'utf8' }).find(
      (name) => /cyberismo-\d{4}-\d{2}-\d{2}\.log$/.test(name),
    );
    expect(file).toBeDefined();
    return readFileSync(join(state, file!), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  };

  const missing = join(tmpdir(), 'cyberismo-cli-log-no-project');

  // The Docker image's cyberismo (CYBERISMO_GLOBAL_CLI) logs inside its
  // container, where this test cannot read the file.
  it.skipIf(process.env.CYBERISMO_GLOBAL_CLI).each([
    ['validate', `validate -p ${missing}`],
    ['migrate', `migrate -p ${missing}`],
    ['create project', `create project Name "Bad Prefix" ${missing}`],
    ['export', `export site ${join(missing, 'out')} -p ${missing}`],
  ])(
    "a failed %s logs its start and its error with the stack to the day's file",
    async (command, args) => {
      const { failed, state } = await runLogged(args);
      expect(failed).toBe(true);
      const records = logRecords(state);
      expect(records[0]).toMatchObject({
        module: 'cli',
        msg: 'Command started',
        command,
      });
      const failure = records.find((r) => r.msg === 'Command failed');
      expect(failure?.err?.stack).toEqual(expect.any(String));
    },
  );

  it('-L prints records at the level on stderr', async () => {
    const { stderr } = await runLogged(`-L info validate -p ${missing}`);
    expect(stderr).toContain('"msg":"Command started"');
  });
}, 100000);
