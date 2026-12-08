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
within the ranges our `package.json` files and their dependencies already
allow. A visible change that comes from the
update itself, such as a parser now turning `<br>` into a newline, is reported
in the comment, not asked about, unless it breaks something.

## 1. List the PRs and what they really change

```bash
gh pr list --author app/dependabot --state open \
  --json number,title,headRefName,headRefOid,mergeable,updatedAt
```

For each PR (or the ones given):

- **Head and base.** The head is `headRefOid`. The base is
  `git merge-base origin/main <head>` (run `git fetch origin main <headRefName>`
  first). Compare everything against the base, not against current `main`, so
  unrelated commits on `main` don't show up as changes.
- **The updates, from the lockfile.** The table in the PR body can be wrong,
  especially after someone regenerated the lockfile. List the package versions
  that differ between base and head:

  ```bash
  pkgs() { git show "$1":pnpm-lock.yaml | grep -oE "^  '?(@[^@/ ]+/)?[^@ ']+@[0-9][^:(' ]*" | sed "s/^  '\?//" | sort -u; }
  diff <(pkgs <base>) <(pkgs <head>)
  ```

  Split the result into direct updates (named in a `package.json`) and
  indirect ones. Mark every major update and every minor update of a `0.x`
  package. Note new packages.

- **CI:** `gh pr checks <n>`, and which commit it ran on. For a failed run,
  `gh run view <run-id> --log-failed`. Search it for `Error`, `✘`, `×`, `FAIL`
  and `does not support`. Playwright lists each failed test as
  `✘ ... [browser] › file:line › name`, with a `(retry #1)` line when it failed
  again on retry.
- **Mergeable:** a PR that conflicts with `main` needs a rebase (step 5). A
  PR that is behind `main` but merges cleanly does not.
- Dependabot closes a PR and opens a new number when it rebases a group after
  other PRs merge. Always work from the current PR, and check its head commit
  again before publishing.

## 2. Set up worktrees

Steps 3 to 5 need a worktree on the head, and step 4's comparisons need one on
the base. Start both now and let installs and builds run in the background
(about five minutes each) while you read release notes for step 4.

```bash
git worktree add .claude/worktrees/deps-<n> <head>
git worktree add .claude/worktrees/deps-<n>-base <base>
```

In each: `git submodule update --init --recursive`, `pnpm install`,
`pnpm build`. If tests or the server fail with
`@cyberismo/node-clingo: no prebuilt binary installed`, run
`pnpm --filter node-clingo run build:native`.

If several PRs need work, give each to its own subagent with its own
worktrees.

## 3. If CI failed: find the cause

Classify each failure:

| Kind                 | Signs                                                                                   | Next step                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Blocked upstream     | A tool rejects the new version: `does not support`, an unmet peer range                 | Check the peer range with `pnpm view <pkg>@latest peerDependencies` and the tool's issue tracker. Don't try to work around it. Step 5. |
| Regression           | The same test fails on retry and passes on `main`                                       | Find the package below, then step 5                                                                                                    |
| Flaky or environment | The test passed on retry, or fails the same way on `main` (`gh run list --branch main`) | Report it. No fix in this PR.                                                                                                          |

For a regression:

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
- Find the behaviour change (release notes, see step 4) and the code that
  depends on it. A test that fails only in one browser often points at code
  that relied on a side effect of the old version.

## 4. Check every update, failing or not

Passing CI shows only that the tests still pass. For each update, find where
we use the package (`grep -rn "<pkg>" tools/*/src tools/*/package.json`, or
`pnpm why -r <pkg>` for an indirect one) and check at a depth that matches the
risk:

- **Major updates, and minor updates of `0.x` packages**, which semver
  allows to break: list the breaking changes from the release notes and
  migration guide, grep our code for each removed or changed API, and report
  the ones we use and the ones we don't. Note any new required peer
  dependency.
- **Other minor and patch updates:** read the release notes for changed
  defaults, deprecations, and fixes to behaviour we might rely on. Patch
  releases do change behaviour. Read sanitizers (dompurify) and parsers
  (marked, node-html-parser) closely.
- **Indirect updates:** a line each is enough, unless the package is a
  security release or something we reach directly.

Release notes: `gh release view <tag> -R <owner/repo>`. When a version has no
GitHub release, or the package is published from a monorepo, read the
changelog in the published package, or diff the two versions:

```bash
mkdir -p /tmp/<pkg> && cd /tmp/<pkg>
curl -sL "$(pnpm view <pkg>@<old> dist.tarball)" | tar xz && mv package old
curl -sL "$(pnpm view <pkg>@<new> dist.tarball)" | tar xz && mv package new
diff -ru old new | less
```

Then check the behaviour where the package actually runs. The idea is the
same everywhere: exercise the code that uses the package in the base and head
worktrees and compare the results. Pick the check by where the package runs:

| Where it runs                  | Examples                                                   | Check                                                                                                                                                                                                                                    |
| ------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Types only                     | `@types/*`                                                 | `pnpm build` type-checks; nothing else to run.                                                                                                                                                                                           |
| Build and bundling             | vite, rollup plugins, Babel, `@vitejs/plugin-react`        | Build both and compare: warnings, the file list and sizes of `tools/app/dist` and `tools/*/dist`, and generated files such as license lists.                                                                                             |
| Lint and formatting            | eslint and its plugins, prettier                           | `pnpm lint` and `pnpm prettier-check` on the head. New warnings or files to reformat are fixes to commit with the update.                                                                                                                |
| Test tooling                   | vitest, Playwright, jsdom, c8, Testing Library             | The suites still run the same number of tests as on the base; a runner update can skip tests silently.                                                                                                                                   |
| Server and CLI code            | Hono, ajv, isomorphic-git, undici, jose, pino, the MCP SDK | The tests nearest the call sites. Then run real work through the CLI on a copy of the repo's `docs/` project in both worktrees and diff the output: `validate`, `export site`, `report`, `show`, `calc`. Read security releases closely. |
| Parsers, sanitizers, renderers | marked, node-html-parser, dompurify, vega, mermaid         | Run both versions over real input and diff the output, for example every `.md` file in the repo through both versions of marked. Faster and more conclusive than a browser.                                                              |
| The app in the browser         | react-arborist, react-resizable-panels, CodeMirror, MUI    | Compare base and head in a browser (see the end of this file), and exercise what our tests don't cover, such as dragging in the tree or resizing panels.                                                                                 |
| Native builds                  | node-gyp, cmake                                            | `pnpm --filter node-clingo run build:native` in the head worktree, and the clingo tests.                                                                                                                                                 |
| CI and release                 | GitHub Actions, packaging tools                            | Read the changes against the workflows that use them; CI on the PR is the test.                                                                                                                                                          |

For a copy of `docs/`, copy it into the worktree (for example `.tmp/docs`) and
run `node <worktree>/tools/cli/bin/run migrate` inside it first. Never run
commands or servers against the repo's own `docs/`: they write to the
project.

Stop when the result is clear. Most patch updates need only the release notes
and the nearest tests; save the slower checks for updates whose notes touch
behaviour we use.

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
- **Conflicts with `main`:** rebase only then. When `package.json` or the
  lockfile conflicts, reapply the PR's `package.json` changes on `main`, keep
  the newer version where both changed a line, and regenerate the lockfile with
  `pnpm install`. A regenerated lockfile can resolve newer versions than the
  PR had: list the updates again (step 1) and check the new ones.

Then run `pnpm build`, `pnpm lint` and `pnpm prettier-check`, and the tests of
the packages the fixes touch. With no fixes, the step 4 checks are enough.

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
2. If the PR's title or description doesn't match the updates it now contains,
   whoever caused that, correct them: `gh pr edit <n> --title ... --body-file ...`.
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
| typescript 6.0.3 → 7.0.2     | major | —      | Left out, see Decisions                                                       |

**Indirect:** notable indirect updates and new packages, one line each.
**CI failure:** what failed, its kind, the package that caused it and how that
was confirmed.
**Fixes pushed:** each commit and what it changes.
**Checked:** what was compared between base and head, how, and the result.
**Decisions:** what the user decided, and why.
**Left open:** anything not fixed or checked.
```

Every direct update gets a row, including "nothing relevant", and so does an
update that was left out. Leave out the lines that don't apply. The head
commit is the one after your push, so a later rebase shows the comment is
stale.

## 8. Report and clean up

Tell the user, per PR (and for the alerts, see below): the link, what was pushed, the decisions applied, and
what is left open.

Then stop the servers you started, by PID (never `pkill -f`, which can match
other processes), and remove your worktrees with `git worktree remove`.

## Security alerts

Most alerts are in indirect dependencies, which Dependabot's version updates
don't touch: the lockfile keeps the version it resolved until something
updates it. Many can be closed by refreshing the lockfile alone.

1. **List the open alerts:**

   ```bash
   gh api 'repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100' --paginate \
     -q '.[] | [.number, .security_advisory.severity, .dependency.package.name, .dependency.scope, .security_vulnerability.vulnerable_version_range, (.security_vulnerability.first_patched_version.identifier // "none"), .security_advisory.ghsa_id, .security_advisory.summary[:80]] | @tsv'
   ```

   Group them by package and vulnerable range: one package often has many
   alerts with the same fix. Skip the ones an open Dependabot PR already
   fixes, and say so in that PR's triage comment.

2. **Find what holds each package back.** For each vulnerable version in the
   lockfile, `pnpm why -r <pkg>` shows who pulls it in. For each parent, check
   whether its range allows the patched version, in the version we have and in
   its latest:

   ```bash
   pnpm view <parent>@<version> dependencies.<pkg>   # the range we have now
   pnpm view <parent> version dependencies.<pkg>     # the parent's latest
   pnpm dlx semver -r '<range>' <patched>            # prints the version if allowed
   ```

   A patched version only in a newer major (such as `glob` 14 when the parent
   wants `^13`) is not allowed by a caret range.

3. **Classify:**

   | Case                                                    | Fix                                                                                                                    |
   | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
   | Direct dependency                                       | Raise its range in `package.json`, as a Dependabot update would, and check it as in step 4. Usually a PR already does. |
   | Indirect, the parent's range already allows it          | Refresh the lockfile (next step). No decision.                                                                         |
   | Indirect, only a newer parent allows it                 | Update the parent, a direct update that gets the step 4 checks.                                                        |
   | Blocked upstream: the parent's latest does not allow it | Needs a decision: wait for the parent, or `pnpm.overrides`. Check the parent's issue tracker for a release planned.    |
   | No patched version                                      | Needs a decision: wait, replace the package, or dismiss.                                                               |

   For each one that stays open, say how exposed we are: the alert's scope
   (`runtime` or `development`), where the package actually runs (shipped in
   the CLI or app, only during a build, only in tests), and whether we reach
   the vulnerable code path at all. That is what the user needs to decide
   between waiting, an override, and dismissing.

4. **Refresh the lockfile** in a worktree on `origin/main`, naming only the
   vulnerable packages:

   ```bash
   pnpm update -r --depth Infinity <pkg> <pkg> ...
   ```

   Check that only `pnpm-lock.yaml` changed (`git diff --stat`), and list what
   moved with the `pkgs` diff from step 1: a refreshed package often brings its
   own dependencies along. Check that every vulnerable version is gone from the
   lockfile, then check the moved packages as indirect updates (step 4), and run
   `pnpm build`, `pnpm lint`, `pnpm prettier-check` and the tests of the
   packages that use them.

5. **Ask** about everything that needs a decision, in one go, as in step 6.

6. **Open one PR** for the refresh and any fixes, on a branch from `main`,
   titled for example "Update vulnerable indirect dependencies". The body holds
   what the triage comment would:

   - A table: package, from, to, and what it comes in through.
   - The other packages that moved with them.
   - How many of the open alerts it should close.
   - Not fixed, waiting on upstream: each package, its alert count, the parent
     and version that hold it back, and where it runs.
   - Testing: what was run and the result, including failures that happen on
     `main` too.

   Dependabot closes the alerts itself once the PR merges and it rescans
   `main`. Report the PR and the alerts left open to the user.

## Comparing the app in a browser

1. Make a migrated copy of `docs/` in each worktree, as in step 4.
2. Start a server per worktree, on different ports, from its `tools/backend`:
   `AUTH_MODE=mock PORT=<port> npm_config_project_path=<worktree>/.tmp/docs node dist/main.js &`.
   Note each PID.
3. Drive both with a small Node script that uses the worktree's own Playwright
   (`createRequire('<worktree>/tools/app/package.json')('@playwright/test')`,
   after `pnpm --filter app exec playwright install chromium firefox`). Set
   `selectors.setTestIdAttribute('data-cy')` and a default timeout. Load each
   page once to warm the server before comparing.
4. Compare the DOM and page errors, not screenshots: screenshots differ by
   timing and anti-aliasing alone. Useful parts: `.doc` (card content),
   `.toc-menu`, `[role=treeitem]` with their `aria-*` state, SVGs and their
   text, `[data-cy=markdownContent]`. Take screenshots only to look at
   differences.
5. Run it in Chromium and Firefox. Anything that writes (dragging cards,
   editing) changes the project copy: recreate the copy before the next run.

Where the UI packages show up: the card tree in the sidebar (react-arborist,
drag to move), the divider between sidebar and content (react-resizable-panels),
the card editor behind `[data-cy=editBodyButton]` (CodeMirror), `[mermaid]`
blocks in card content (mermaid; add one to the copy if none exists), cards
with the vega or graph macros, tables of contents (node-html-parser), and a
skill's Markdown preview at `/configuration/.../skills/<name>/skillContent`
behind `[data-cy=previewTab]` (marked).
