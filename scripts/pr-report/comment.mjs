// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Writes or updates the one comment on a pull request that says how to try
// its cyberismo-dev build, what the build weighs against the base branch, and
// how fast its CLI is against the commit it branches off. Run by
// .github/workflows/binary-comment.yml after a Binary or Performance run; it
// shows whatever the newest runs of both for the commit have so far. Needs
// `gh` with a token that can read actions and write pull requests.
//
//   REPO=owner/name RUN_ID=<Binary or Performance run> node scripts/pr-report/comment.mjs
//
// With --dry-run, prints the comment instead of posting it.
//
// Only pull requests from branches of this repository are built (see
// binary.yml), so their authors can push here anyway. The run's artifacts are
// still read as data only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MARKER, render } from './render.mjs';

const TARGETS = ['linux-x64', 'darwin-arm64'];
// How many commits below where the pull request branches off to look
// through for a build of the base branch: a push to the branch cancels the
// build of the one before, so the commit itself may have none.
const BASELINE_DEPTH = 30;

const repo = process.env.REPO;
const runId = process.env.RUN_ID;
const dryRun = process.argv[2] === '--dry-run';
if (!repo || !/^\d+$/.test(runId ?? '')) {
  console.error('usage: REPO=owner/name RUN_ID=<run> comment.mjs [--dry-run]');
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

/**
 * Downloads the artifacts of a run whose names match a pattern; each goes
 * into its own directory under `dir`, named after the artifact. False when
 * there are none.
 */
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

// 1. The pull request, which must still be open, come from a branch of this
//    repository, and be at the commit the run built.
const run = api(`repos/${repo}/actions/runs/${runId}`);
const number = run.pull_requests?.[0]?.number;
if (!Number.isInteger(number)) {
  console.log('Not the run of a pull request of this repository.');
  process.exit(0);
}
const pr = api(`repos/${repo}/pulls/${number}`);
if (pr.head.repo?.full_name !== repo) {
  console.log(`Pull request ${number} comes from a fork; nothing to do.`);
  process.exit(0);
}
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

/** The newest run of a workflow for the pull request's commit. */
// The newest run of a workflow for the commit on the pull request's own
// branch: a fork can open a pull request at the same commit, and its runs
// must not be taken.
function latestRun(workflow) {
  return api(
    `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${run.head_sha}&event=pull_request&per_page=20`,
  ).workflow_runs.find(
    (r) =>
      r.head_repository?.full_name === repo && r.head_branch === pr.head.ref,
  );
}

// 2. The builds, and when their binaries expire.
const binary = latestRun('binary.yml');
const builds = {};
const expires = {};
if (binary) {
  for (const job of api(`repos/${repo}/actions/runs/${binary.id}/jobs`).jobs) {
    const target = job.name.replace(/^Build /, '');
    if (TARGETS.includes(target)) {
      builds[target] = job.status === 'completed' ? job.conclusion : 'pending';
    }
  }
  for (const artifact of api(
    `repos/${repo}/actions/runs/${binary.id}/artifacts`,
  ).artifacts) {
    const target = artifact.name.replace(/^cyberismo-dev-/, '');
    if (TARGETS.includes(target) && !artifact.expired) {
      expires[target] = artifact.expires_at;
    }
  }
}

// 3. The timings, from the Performance run.
function perfOf(timed) {
  if (!timed) return undefined;
  const url = timed.html_url;
  if (timed.status !== 'completed') return { state: 'running', url };
  if (timed.conclusion !== 'success') return { state: 'failed', url };
  const dir = join(work, 'perf');
  const data = download(timed.id, 'perf', dir)
    ? readJson(join(dir, 'perf', 'perf.json'))
    : undefined;
  return data ? { state: 'done', url, data } : { state: 'failed', url };
}

// 4. The baseline: the successful build of the base branch at the commit the
//    pull request branches off, or at the nearest commit below it that has
//    one. Without it, the comment shows sizes without a comparison.
function findBaseline() {
  const ref = pr.base.ref;
  const mergeBase = api(
    `repos/${repo}/compare/${encodeURIComponent(ref)}...${pr.head.sha}?per_page=1`,
  ).merge_base_commit.sha;
  const commits = api(
    `repos/${repo}/commits?sha=${mergeBase}&per_page=${BASELINE_DEPTH}`,
  );
  for (const { sha } of commits) {
    // Filtered here rather than with `status=success`, which leaves out some
    // finished runs (as install.sh notes).
    const built = api(
      `repos/${repo}/actions/workflows/binary.yml/runs?head_sha=${sha}&event=push&per_page=10`,
    ).workflow_runs.find((r) => r.conclusion === 'success');
    if (!built) continue;
    const reports = reportsOf(built.id);
    if (Object.keys(reports).length === 0) return undefined;
    return { ref, sha, exact: sha === mergeBase, reports };
  }
  return undefined;
}

// A failed lookup costs only its section, not the comment.
let perf;
try {
  perf = perfOf(latestRun('perf.yml'));
} catch (error) {
  console.log(`No timings: ${error.message}`);
}

let baseline;
try {
  baseline = findBaseline();
} catch (error) {
  console.log(`No baseline: ${error.message}`);
}

const body = render({
  repo,
  number,
  sha: run.head_sha,
  runUrl: (binary ?? run).html_url,
  builds,
  expires,
  reports: binary ? reportsOf(binary.id) : {},
  baseline,
  author: { login: pr.user.login, bot: pr.user.type !== 'User' },
  baseRef: pr.base.ref,
  perf,
});

if (dryRun) {
  process.stdout.write(body);
  process.exit(0);
}

// 5. One comment per pull request, edited in place: an edit sends no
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
