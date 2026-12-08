---
name: dependabot-triage
description: Triage open Dependabot PRs - why each one fails CI, which package in a group causes it, what a major update changes for our code - and prepare fixes on local branches. Use when asked to look at, triage or fix Dependabot updates.
argument-hint: '[PR number ... | empty for all open Dependabot PRs]'
disable-model-invocation: true
---

# Triage Dependabot PRs

Dependabot groups updates (see `.github/dependabot.yml`), so one failing
package holds back every other update in its group. The job is to find that
package, decide what to do about it, and get the rest merged.

Never push, comment on a PR, add `ignore` rules to `.github/dependabot.yml` or
add `pnpm.overrides` unless the user asks. Prepare fixes as local commits and
report.

## 1. List the PRs

```bash
gh pr list --author app/dependabot --state open \
  --json number,title,headRefName,headRefOid,mergeable,updatedAt
```

For each PR (or the ones given):

- The updates: the table in the PR body (`gh pr view <n> --json body`).
  Mark every major update.
- CI: `gh pr checks <n>`. For a failed run, `gh run view <run-id> --log-failed`.
  Search it for `Error`, `✘`, `×`, `FAIL` and `does not support`. Playwright
  lists each failed test as `✘ ... [browser] › file:line › name`, with a
  `(retry #1)` line when it failed again on retry.
- Dependabot closes a PR and opens a new number when it rebases a group after
  other PRs merge. Always work from the current PR, and check its head commit
  again before reporting.

## 2. Classify each failure

| Kind                 | Signs                                                                                   | Next step                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Blocked upstream     | A tool rejects the new version: `does not support`, an unmet peer range                 | Step 4. Check the peer range with `pnpm view <pkg>@latest peerDependencies` and the tool's issue tracker. Don't try to work around it. |
| Regression           | The same test fails on retry and passes on `main`                                       | Steps 3 and 5                                                                                                                          |
| Flaky or environment | The test passed on retry, or fails the same way on `main` (`gh run list --branch main`) | Report it. No fix in this PR.                                                                                                          |

## 3. Find the package

Work in a worktree on the PR head, one per PR. If several PRs fail, give each
to its own subagent with its own worktree.

```bash
git fetch origin <headRefName>
git worktree add .claude/worktrees/deps-<n> FETCH_HEAD
```

Set up as `AGENTS.md` says (submodules before `pnpm install`), then `pnpm build`.

- Reproduce the single failing test, not the whole suite. For example, from
  `tools/app`: `pnpm exec playwright test e2e/tests/<file>.spec.ts:<line> --project=firefox`
  (install the browser first). Full suites time out under load on a
  developer machine, and those timeouts are not regressions.
- Bisect: set one package back to its old version in its `package.json`,
  `pnpm install`, rebuild if it is used at build time, and re-run the test.
  Start with the major updates and the packages closest to the failing code.
- `pnpm install` during a bisect re-resolves other packages too. When done,
  restore the PR's lockfile (`git checkout <head> -- pnpm-lock.yaml`) and
  confirm the result against it.
- Find the behaviour change: release notes (`gh release view <tag> -R <owner/repo>`)
  or the package's diff between the two versions, and the code that depends
  on it. A test that fails only in one browser often points at code that
  relied on a side effect of the old version.

## 4. Check every update, failing or not

Passing CI shows only that the tests still pass. Check each update in the
group, at a depth that matches the risk:

- **Major updates, and minor updates of `0.x` packages**, which semver
  allows to break:
  - List the breaking changes from the release notes and migration guide.
  - Grep our code (`tools/*/src`) for each removed or changed API. Report the
    ones we use and the ones we don't.
  - Note any new required peer dependency.
- **Other minor and patch updates:** read the release notes for changed
  defaults, deprecations, and fixes to behaviour we might rely on. Patch
  releases do change behaviour. Read sanitizers (dompurify) and parsers
  (marked, node-html-parser) closely.
- **Anything the app renders or runs in the browser** (editor, tree,
  panels, diagrams, charts, forms), at any version step: name the behaviour
  our tests don't cover, for example dragging in the tree, resizing panels or
  how a diagram renders. Check it with Playwright on `main` and on the PR,
  comparing what each shows: DOM state, screenshots and console errors.

## 5. Decide and prepare the fix

- **Our code relied on the old behaviour:** fix our code in a commit on top of
  the PR head. Read the package's `ARCHITECTURE.md` first. Verify the failing
  test in every browser CI runs (`PLAYWRIGHT_BROWSERS` in
  `.github/workflows/build-and-test.yml`).
- **Blocked upstream:** set the package back to its current range in every
  `package.json` that lists it, run `pnpm install`, and commit with the reason
  and what unblocks it, for example "Keep TypeScript 6 until typescript-eslint
  supports TypeScript 7". Dependabot offers the update again later.
- **Unclear, or a product decision:** don't fix it. Report the options.

Then run `pnpm build`, `pnpm lint` and `pnpm prettier-check`, plus the tests of
the packages the fix touches.

## 6. Report

One block per PR:

- The PR number and head commit, the updates (majors marked), and the CI state.
- For each failure: its kind, the package that causes it (and how you know),
  and the fix with its local branch and commit, or why there is none.
- What step 4 found for each update, including "nothing relevant", and what was checked by hand.
- What the user decides: whether to push the fix onto the Dependabot branch,
  and whether to add an ignore rule or override.

Pushing onto a Dependabot branch makes Dependabot stop rebasing that PR, so
whoever merges it rebases it by hand. Grouped PRs often change neighbouring
lines in the same `package.json`, so once one merges the next one conflicts.
Say so in the report.
