---
name: dependabot-triage
description: Triage open Dependabot PRs - why each one fails CI, which package in a group causes it, what each update changes for our code - fix what is clear, push the fixes to the PR and leave one triage comment on it. Asks before anything that needs a decision. Use when asked to look at, triage or fix Dependabot updates.
argument-hint: '[PR number ... | empty for all open Dependabot PRs]'
disable-model-invocation: true
---

# Triage Dependabot PRs

Dependabot groups updates (see `.github/dependabot.yml`), so one failing
package holds back every other update in its group. The job is to find that
package, fix what is clear, and leave each PR ready to merge with one comment
that says what every update changes.

What needs a decision is the user's: ask before pushing or commenting on a PR
that has one (step 6). When a PR has nothing to decide, push its fixes and post
its comment without asking.

Needs a decision:

- Leaving an update out of the PR, or holding a package back.
- Adding `ignore` rules to `.github/dependabot.yml` or `pnpm.overrides`.
- A fix that changes what users see or do, or one with more than one
  reasonable approach.
- Anything you are unsure about.

No decision needed: a fix where our code relied on the old behaviour and the
change keeps today's behaviour, a rebase onto `main` with a regenerated
lockfile, and the comment itself.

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

## 5. Prepare the fixes

Commit each fix on top of the PR head in its worktree:

- **Our code relied on the old behaviour:** fix our code. Read the package's
  `ARCHITECTURE.md` first. Verify the failing test in every browser CI runs
  (`PLAYWRIGHT_BROWSERS` in `.github/workflows/build-and-test.yml`).
- **Blocked upstream:** the usual fix is to set the package back to its current
  range in every `package.json` that lists it, run `pnpm install`, and commit
  with the reason and what unblocks it, for example "Keep TypeScript 6 until
  typescript-eslint supports TypeScript 7". This needs a decision: prepare it,
  then ask.
- **Conflicts with `main`:** rebase. When `package.json` or the lockfile
  conflicts, reapply the PR's `package.json` changes on `main`, keep the newer
  version where both changed a line, and regenerate the lockfile with
  `pnpm install`.

Then run `pnpm build`, `pnpm lint` and `pnpm prettier-check`, plus the tests of
the packages the fixes touch.

## 6. Ask, if anything needs a decision

Before pushing or commenting on a PR, collect everything in it that needs a
decision (see the list at the top) and ask the user in one go, with
AskUserQuestion. For each decision, say what you found, the options and what
you recommend. Apply the answers, then publish. A PR with nothing to decide
goes straight to step 7.

## 7. Publish

1. Push the fix commits to the PR's branch (`git push origin HEAD:<headRefName>`;
   `--force-with-lease=<headRefName>:<old head>` after a rebase). Pushing onto a
   Dependabot branch makes Dependabot stop rebasing that PR, so later
   conflicts with `main` are ours to fix. Grouped PRs often change
   neighbouring lines in the same `package.json`, so once one merges the next
   one conflicts.
2. If the fixes changed which updates the PR contains, update its title and
   description to match.
3. Post the triage comment, or edit the earlier one: find it by the marker
   `<!-- dependabot-triage -->` (`gh api repos/{owner}/{repo}/issues/<n>/comments`)
   and update it with `gh api -X PATCH`, so a PR has only one. The repository is
   public: no internal links or names, as in `AGENTS.md`.

```markdown
<!-- dependabot-triage -->

### Dependency triage · head `<short sha>` · CI: <passing | failing: check>

| Update                       | Step  | Risk   | Notes                                                                         |
| ---------------------------- | ----- | ------ | ----------------------------------------------------------------------------- |
| react-arborist 4.1.2 → 5.0.0 | major | medium | Uses none of the removed APIs; tree no longer accepts native drops (not used) |
| dompurify 3.5.0 → 3.5.1      | patch | low    | Release notes read; no change to options we use                               |

**CI failure:** what failed, its kind, the package that caused it and how that
was confirmed.
**Fixes pushed:** each commit and what it changes.
**Checked by hand:** what was compared on `main` and the PR, and the result.
**Decisions:** what the user decided, and why.
**Left open:** anything not fixed or checked.
```

Every update gets a row, including "nothing relevant". The head commit is the
one after your push, so a later rebase shows the comment is stale.

## 8. Report

Tell the user, per PR: the link, what was pushed, the decisions applied, and
what is left open.
