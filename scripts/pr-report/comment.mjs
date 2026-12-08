// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Writes or updates the one comment on a pull request that says how to try
// its cyberismo-dev build and what the build weighs against the base branch.
// Run by .github/workflows/binary-comment.yml after a Binary run; needs `gh`
// with a token that can read actions and write pull requests.
//
//   REPO=owner/name RUN_ID=<Binary run> node scripts/pr-report/comment.mjs
//
// With --dry-run <pull request>, prints the comment instead of posting it.
//
// The run's artifacts were made by the pull request's code, so they are read
// as data only, and the pull request number in them is checked against
// GitHub before anything is posted.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MARKER, render } from './render.mjs';

const TARGETS = ['linux-x64', 'darwin-arm64'];
// How many of the base branch's newest builds to look through for the one
// nearest below where the pull request branches off.
const BASELINE_CANDIDATES = 15;

const repo = process.env.REPO;
const runId = process.env.RUN_ID;
const dryRun = process.argv[2] === '--dry-run';
if (!repo || !/^\d+$/.test(runId ?? '') || (dryRun && !process.argv[3])) {
  console.error(
    'usage: REPO=owner/name RUN_ID=<run> comment.mjs [--dry-run <pull request>]',
  );
  process.exit(1);
}

function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function api(path, ...flags) {
  return JSON.parse(gh(['api', ...flags, path]));
}

const work = mkdtempSync(join(tmpdir(), 'pr-report-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));

/** Downloads the named artifacts of a run; false when there are none. */
function download(run, pattern, dir) {
  try {
    gh(['run', 'download', String(run), '-R', repo, '-p', pattern, '-D', dir]);
    return true;
  } catch {
    return false;
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The size report of each target in a run, from its report-<target> artifacts. */
function reportsOf(run) {
  const dir = join(work, `reports-${run}`);
  const reports = {};
  if (!download(run, 'report-*', dir)) return reports;
  for (const target of TARGETS) {
    const file = join(dir, `report-${target}`, 'sizes.json');
    if (existsSync(file)) {
      const report = readJson(file);
      if (report && typeof report === 'object') reports[target] = report;
    }
  }
  return reports;
}

// 1. The pull request. Its number comes from the run's `pr` artifact, since
//    GitHub leaves it out of the run of a fork's pull request.
const run = api(`repos/${repo}/actions/runs/${runId}`);
let number;
if (dryRun) {
  number = process.argv[3];
} else {
  const dir = join(work, 'pr');
  number = download(runId, 'pr', dir)
    ? String(readJson(join(dir, 'pr.json'))?.number ?? '')
    : '';
}
if (!/^\d+$/.test(number)) {
  console.log('No pull request number in the run; nothing to do.');
  process.exit(0);
}
const pr = api(`repos/${repo}/pulls/${number}`);
if (!dryRun && pr.head.sha !== run.head_sha) {
  console.log(
    `Pull request ${number} is at ${pr.head.sha}, not ${run.head_sha}; a newer run will comment.`,
  );
  process.exit(0);
}
if (pr.state !== 'open') {
  console.log(`Pull request ${number} is ${pr.state}; nothing to do.`);
  process.exit(0);
}

// 2. The run's builds, and when their binaries expire.
const builds = {};
for (const job of api(`repos/${repo}/actions/runs/${runId}/jobs`).jobs) {
  const target = job.name.replace(/^Build /, '');
  if (TARGETS.includes(target)) builds[target] = job.conclusion ?? 'pending';
}
const expires = {};
for (const artifact of api(`repos/${repo}/actions/runs/${runId}/artifacts`)
  .artifacts) {
  const target = artifact.name.replace(/^cyberismo-dev-/, '');
  if (TARGETS.includes(target) && !artifact.expired) {
    expires[target] = artifact.expires_at;
  }
}

// 3. The baseline: the base branch's build where the pull request branches
//    off, or the nearest built commit before it (a push to the branch
//    cancels the build of the one before).
function findBaseline() {
  const ref = pr.base.ref;
  const mergeBase = api(`repos/${repo}/compare/${ref}...${pr.head.sha}`)
    .merge_base_commit.sha;
  const runs = api(
    `repos/${repo}/actions/workflows/binary.yml/runs?branch=${encodeURIComponent(ref)}&event=push&per_page=50`,
  ).workflow_runs.filter((r) => r.conclusion === 'success');
  for (const candidate of runs.slice(0, BASELINE_CANDIDATES)) {
    const exact = candidate.head_sha === mergeBase;
    if (!exact) {
      const { status } = api(
        `repos/${repo}/compare/${candidate.head_sha}...${mergeBase}`,
      );
      if (status !== 'ahead') continue;
    }
    const reports = reportsOf(candidate.id);
    if (Object.keys(reports).length === 0) return undefined;
    return { ref, sha: candidate.head_sha, exact, reports };
  }
  return undefined;
}

const body = render({
  repo,
  number: Number(number),
  sha: run.head_sha,
  fork: pr.head.repo?.full_name !== repo,
  runUrl: run.html_url,
  builds,
  expires,
  reports: reportsOf(runId),
  baseline: findBaseline(),
});

if (dryRun) {
  process.stdout.write(body);
  process.exit(0);
}

// 4. One comment per pull request, edited in place: an edit sends no
//    notification.
const existing = api(
  `repos/${repo}/issues/${number}/comments?per_page=100`,
  '--paginate',
  '--slurp',
)
  .flat()
  .find(
    (c) => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER),
  );
if (existing) {
  gh([
    'api',
    '-X',
    'PATCH',
    `repos/${repo}/issues/comments/${existing.id}`,
    '-f',
    `body=${body}`,
  ]);
  console.log(`Updated ${existing.html_url}`);
} else {
  const created = JSON.parse(
    gh([
      'api',
      `repos/${repo}/issues/${number}/comments`,
      '-f',
      `body=${body}`,
    ]),
  );
  console.log(`Created ${created.html_url}`);
}
