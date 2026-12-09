---
name: dependabot-triage
description: Triage open Dependabot PRs and security alerts - what each update changes for our code, why a PR fails CI and which package in a group causes it, and which alerts a lockfile refresh can close - fix what is clear, push the fixes or open a PR, and leave one triage comment. Asks before anything that needs a decision. Use when asked to look at, triage or fix Dependabot updates or vulnerabilities.
argument-hint: '[PR number ... | alerts | empty for all open Dependabot PRs, then alerts]'
disable-model-invocation: true
---

# Triage Dependabot PRs

Dependabot groups updates (see `.github/dependabot.yml`), so one failing
package holds back every other update in its group, and a green PR can still
change behaviour our tests don't cover. The job is to find out what every
update changes for us, fix what is clear, and leave each PR ready to merge with
one comment that says what was found. Then the same for the security alerts
that no open PR fixes (see "Security alerts" below). Given PR numbers, do only
those PRs; given `alerts`, only the alerts.

What needs a decision is the user's: ask before pushing or commenting on a PR
that has one (step 6). When a PR has nothing to decide, push its fixes and post
its comment without asking.

Needs a decision:

- Leaving an update out of the PR, or holding a package back.
- Adding `ignore` rules to `.github/dependabot.yml` or `pnpm.overrides`.
- Dismissing a security alert, or leaving one open that a change of ours
  could fix.
- A fix of ours that changes what users see or do, or one with more than one
  reasonable approach.
- Anything you are unsure about.

No decision needed: a fix where our code relied on the old behaviour and the
fix keeps today's behaviour, a rebase onto `main`, correcting the PR
description, the comment itself, and a PR that only refreshes the lockfile
within the ranges that already allow it. A visible change that comes from the
update itself, such as a parser now turning `<br>` into a newline, is reported
in the comment, not asked about, unless it breaks something.

## 1. List the PRs and what they really change

For each open Dependabot PR (or the ones given):

- Compare the head against its merge-base with `main`, not against current
  `main`, so unrelated commits on `main` don't show up as changes.
- Take the updates from the lockfile diff, not the PR body: the body can be
  wrong, especially after someone regenerated the lockfile. Split them into
  direct updates (named in a `package.json`) and indirect ones, and mark every
  major update, every minor update of a `0.x` package, and new packages.
- Note the CI result and which commit it ran on, and whether the PR conflicts
  with `main`. Being behind `main` is fine; only a conflict needs a rebase.
- Dependabot closes a PR and opens a new number when it rebases a group after
  other PRs merge. Work from the current PR, and check its head again before
  publishing.

## 2. Set up worktrees

Steps 3 to 5 need a worktree on the head, and step 4's comparisons one on the
base. Set up both early (submodules, install, build; see `AGENTS.md`) and let
them build in the background while you read release notes. If tests or the
server fail with `@cyberismo/node-clingo: no prebuilt binary installed`, run
`pnpm --filter node-clingo run build:native`. If several PRs need work, give
each to its own subagent.

## 3. If CI failed: find the cause

Classify each failure:

- **Blocked upstream:** a tool rejects the new version (`does not support`, an
  unmet peer range). Check whether the tool's latest release or its tracker
  has support on the way; don't work around it. Step 5.
- **Regression:** the test fails again on retry and passes on `main`. Find the
  package that causes it, then step 5.
- **Flaky or environment:** it passed on retry, or fails the same way on
  `main`. Report it; no fix in this PR.

For a regression, reproduce the single failing test, not the whole suite:
full suites time out under load on a developer machine, and those timeouts are
not regressions. Bisect by setting packages back one at a time, starting with
the majors and those closest to the failing code. Installing during a bisect
re-resolves other packages too, so restore the PR's lockfile afterwards and
confirm against it. Then find the behaviour change and the code that depends
on it; a test that fails in only one browser often points at code that relied
on a side effect of the old version.

## 4. Check every update, failing or not

Passing CI shows only that the tests still pass. For each update, find where
we use the package and check at a depth that matches the risk:

- **Majors and `0.x` minors:** go through the breaking changes and migration
  guide, and report which ones touch code we have. Note any new required peer
  dependency.
- **Other minors and patches:** read the release notes for changed defaults,
  deprecations, and fixes to behaviour we might rely on. Patch releases do
  change behaviour; read sanitizers and parsers closely.
- **Indirect updates:** a line each, unless it is a security release or
  something we reach directly.

When a package has no release notes (often in monorepos), read its published
changelog or diff the two published versions.

Then check the behaviour where the package runs, by exercising the code that
uses it in the base and head worktrees and comparing:

- **Types only:** the build type-checks; nothing else to run.
- **Build and bundling:** compare build warnings and output (files, sizes,
  generated files such as license lists).
- **Lint and formatting:** new warnings or reformatting are fixes to commit
  with the update.
- **Test tooling:** the suites still run the same number of tests; a runner
  update can skip tests silently.
- **Server and CLI code:** the nearest tests, then real work through the CLI
  (`validate`, `export site`, `report`, `show`, `calc`) on a copy of `docs/` in
  both worktrees, with the outputs diffed.
- **Parsers, sanitizers, renderers:** run both versions over real input from
  the repo and diff the output. Faster and more conclusive than a browser.
- **The app:** compare base and head in a browser (see the end of this file),
  especially what our tests don't cover, such as dragging or resizing.
- **Native builds:** rebuild node-clingo and run its tests.
- **CI and release:** read the changes against the workflows that use them; CI
  on the PR is the test.

For a copy of `docs/`, copy it into the worktree and run the CLI's `migrate`
in it first. Never run commands or servers against the repo's own `docs/`:
they write to the project.

Stop when the result is clear. Most patch updates need only the release notes
and the nearest tests.

## 5. Prepare the fixes

Commit each fix on top of the PR head:

- **Our code relied on the old behaviour:** fix our code (read the package's
  `ARCHITECTURE.md` first), and verify it in every browser CI runs.
- **Blocked upstream:** usually set the package back to its current range and
  say in the commit why and what unblocks it, for example "Keep TypeScript 6
  until typescript-eslint supports TypeScript 7". Needs a decision: prepare
  it, then ask.
- **Conflicts with `main`:** reapply the PR's `package.json` changes on
  `main`, keeping the newer version where both changed a line, and regenerate
  the lockfile. That can resolve newer versions than the PR had, so list the
  updates again and check the new ones.

Then build, lint, check formatting, and run the tests of the packages the
fixes touch.

## 6. Ask, if anything needs a decision

Collect everything in the PR that needs a decision and ask the user in one go
with AskUserQuestion: what you found, the options and your recommendation.
Apply the answers, then publish.

## 7. Publish

1. Push the fixes to the PR's branch. Once anyone pushes to it, Dependabot
   stops rebasing that PR, so later conflicts are ours to fix; grouped PRs
   often touch neighbouring `package.json` lines, so the next one to merge
   usually conflicts.
2. If the PR's title or description no longer matches its updates, correct
   them, whoever caused it.
3. Post the triage comment, or edit the earlier one (found by its marker) so a
   PR has only one. The repository is public: no internal links or names, as in
   `AGENTS.md`.

```markdown
<!-- dependabot-triage -->

### Dependency triage · head `<short sha>` · CI: <passing | failing: check>

| Update                       | Step  | Risk   | Notes                                                                         |
| ---------------------------- | ----- | ------ | ----------------------------------------------------------------------------- |
| react-arborist 4.1.2 → 5.0.0 | major | medium | Uses none of the removed APIs; tree no longer accepts native drops (not used) |
| dompurify 3.5.0 → 3.5.1      | patch | low    | Release notes read; no change to options we use                               |
| typescript 6.0.3 → 7.0.2     | major | —      | Left out, see Decisions                                                       |

**Indirect:** notable indirect updates and new packages, one line each.
**CI failure:** what failed, its kind, the package that caused it and how that
was confirmed.
**Fixes pushed:** each commit and what it changes.
**Checked:** what was compared between base and head, how, and the result.
**Decisions:** what the user decided, and why.
**Left open:** anything not fixed or checked.
```

Every direct update gets a row, including "nothing relevant", and so does one
that was left out. Leave out the lines that don't apply. The head commit is the
one after your push, so a later rebase shows the comment is stale.

## 8. Report and clean up

Tell the user, per PR and for the alerts: the link, what was pushed, the
decisions applied, and what is left open. Stop the servers you started by PID
(never `pkill -f`) and remove your worktrees.

## Security alerts

Most alerts are in indirect dependencies, which Dependabot's version updates
don't touch: the lockfile keeps what it resolved until something updates it.
One worktree on `main` is enough here.

- List the open alerts and group them by package. Skip the ones an open
  Dependabot PR already fixes.
- For each vulnerable version, find the parent that pulls it in and whether
  its range, in the version we have and in its latest, allows the patched
  version. Often the patch is only in a newer major the parent doesn't allow.
- If the ranges already allow it, refreshing the lockfile for just those
  packages fixes it (`pnpm update` reaches indirect packages too), with no
  decision needed. Check that nothing but the lockfile changed. A refresh also
  moves other packages, sometimes to a version already in the lockfile, which
  a package list diff shows only as a removal: read the lockfile diff. Check
  each moved package as an indirect update (step 4).
- If only a newer parent allows it, that is a direct update to check as in
  step 4. If even the latest parent doesn't, or there is no patch, it is a
  decision. To help decide, find out:
  - Whether upstream has a release, PR or issue on the way that moves to the
    patched version.
  - Whether we still need the parent at all; removing or replacing it may be
    the best fix.
  - How exposed we are: does the package ship in the CLI or app, or only run
    in builds or tests, and do we reach the vulnerable code with untrusted
    input? `devDependencies` don't ship, and node-clingo's `install` script
    (node-gyp) is removed on publish (`scripts/manage-publish-manifest.js`).

  The options are then: wait, our own change, `pnpm.overrides`, or dismiss.

- Ask as in step 6, then open one PR from `main` for whatever can be fixed now,
  even if every other alert waits. Its description is the triage report: what
  moved and through which parent, how many alerts it closes, and what stays
  open, why and what unblocks it. With nothing to fix, report that to the user
  instead. Dependabot closes the alerts after the merge.

## Comparing the app in a browser

- Run a backend per worktree on its own port, each on its own migrated copy of
  `docs/`: from `tools/backend`,
  `AUTH_MODE=mock PORT=<port> npm_config_project_path=<copy> node dist/main.js`.
- Drive both with a small script using the worktree's own Playwright. Our test
  IDs are `data-cy` attributes. Load each page once first: a cold server is
  slow.
- Compare the DOM and page errors, not screenshots, which differ by timing
  alone. Run Chromium and Firefox. Anything that writes, such as dragging
  cards or editing, changes the copy: recreate it before the next run.

Where the UI packages show up: the card tree in the sidebar (react-arborist),
the divider between sidebar and content (react-resizable-panels), the card
editor (CodeMirror), `[mermaid]` blocks in card content (add one to the copy if
none exists), the vega and graph macros, tables of contents
(node-html-parser), and a skill's Markdown preview in the configuration view
(marked).
