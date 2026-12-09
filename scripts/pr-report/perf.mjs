// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Times a few CLI commands of two builds of the repository, for the pull
// request comment that comment.mjs writes. Both run on a copy of the base
// checkout's docs project, each migrated by that build, so a pull request
// that edits the docs does not change the input.
// Both checkouts must be built (`pnpm build`). The builds take turns
// (base, head, head, base, ...) so that a runner slowing down mid-run hits
// both alike. Prints JSON.
//
//   node scripts/pr-report/perf.mjs <base checkout> <head checkout> [runs]
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [baseDir, headDir, runsArg] = process.argv.slice(2);
if (!baseDir || !headDir) {
  console.error('usage: perf.mjs <base checkout> <head checkout> [runs]');
  process.exit(1);
}
const runs = Number(runsArg ?? 5);

const work = mkdtempSync(join(tmpdir(), 'pr-perf-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));

// Loaded into every timed process; records its peak memory when it exits.
const hook = join(work, 'rss-hook.mjs');
writeFileSync(
  hook,
  `import { writeFileSync } from 'node:fs';
process.on('exit', () => {
  if (process.env.PR_PERF_RSS) {
    writeFileSync(process.env.PR_PERF_RSS, String(process.resourceUsage().maxRSS * 1024));
  }
});
`,
);

/** A copy of the base's docs project, migrated by the build. */
function fixture(build, name) {
  const dir = join(work, `${build.name}-${name}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(resolve(baseDir), 'docs'), dir, { recursive: true });
  const migrated = run(build, dir, ['migrate']);
  if (migrated.status !== 0) {
    throw new Error(`${build.name} cannot migrate docs: ${migrated.output}`);
  }
  return dir;
}

function run(build, cwd, args) {
  const rssFile = join(work, 'rss');
  rmSync(rssFile, { force: true });
  const start = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [build.cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_OPTIONS: `--import=${pathToFileURL(hook).href}`,
      PR_PERF_RSS: rssFile,
    },
    maxBuffer: 256 * 1024 * 1024,
  });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`.slice(-2000),
    ms,
    rss: existsSync(rssFile) ? Number(readFileSync(rssFile, 'utf8')) : 0,
  };
}

// Each step runs in the project directory. A step that changes the project
// gets a new copy before every run, made outside the timing.
const steps = [
  { name: 'Start-up (`--version`)', args: () => ['--version'] },
  { name: '`validate`', args: () => ['validate'] },
  { name: '`show cards`', args: () => ['show', 'cards'] },
  {
    name: '`show card docs_10 -d`',
    args: () => ['show', 'card', 'docs_10', '-d'],
  },
  {
    name: '`create card base/templates/page`',
    args: () => ['create', 'card', 'base/templates/page'],
    writes: true,
  },
  {
    name: '`export site`',
    args: (build) => ['export', 'site', join(work, `${build.name}-site`)],
  },
];

const builds = [
  { name: 'base', root: resolve(baseDir) },
  { name: 'head', root: resolve(headDir) },
].map((build) => ({ ...build, cli: join(build.root, 'tools/cli/bin/run') }));
for (const build of builds) build.project = fixture(build, 'docs');

const results = steps.map((step) => ({
  name: step.name,
  ...Object.fromEntries(builds.map((b) => [b.name, { ms: [], rss: [] }])),
}));

// One untimed run of every step first, so neither build pays for a cold disk
// cache.
for (let i = -1; i < runs; i++) {
  const order = i % 2 === 0 ? builds : [...builds].reverse();
  for (const build of order) {
    steps.forEach((step, s) => {
      const cwd = step.writes ? fixture(build, 'scratch') : build.project;
      const result = run(build, cwd, step.args(build));
      if (result.status !== 0) {
        console.error(
          `${build.name}: ${step.name} failed (${result.status}):\n${result.output}`,
        );
        process.exit(1);
      }
      if (i >= 0) {
        results[s][build.name].ms.push(Math.round(result.ms));
        results[s][build.name].rss.push(result.rss);
      }
    });
  }
}

console.log(JSON.stringify({ runs, steps: results }, null, 2));
