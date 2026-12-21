# Changelog

## [1.7.0] — 2026-12-21

### Highlights

Reports can now be checks that a CI/CD pipeline runs: a report query sets the exit code of `cyberismo report`, which takes the report name and its parameters on the command line. A host can show its own notices and the admins' announcements as banners in the app, and the server leaves access rules and roles to the host. The schema version is now 10, so run `cyberismo migrate` on existing projects; it changes no files.

### Breaking changes

- Schema version 10: reports can be checks, with `"exitCode": "required"` in their metadata and `exitCode(Code)` facts from their query, and `cyberismo report <name> --param key=value --card <cardKey>` exits with the highest code; MCP `run_report` returns it, and the new `xmlEscape` and `shellEscape` helpers write XML (such as JUnit) and shell arguments. Cyberismo 1.6.0 and older can no longer open projects or modules at schema version 10; run `cyberismo migrate` to upgrade (no files change), and upgrade every user of a shared project or module before committing the bump (#1841)
- In report query templates, `{{x}}` escapes the value for a logic program string instead of for HTML, so `&`, `<`, `>` and quotes reach the logic unchanged instead of as HTML entities; inside a `{{#quoted}}` block, use `{{{x}}}` (#1841)
- MCP `run_logic_program` returns every atom the program shows, grouped by predicate, in place of the `result` rows (#1817)
- The server has no access rules of its own: without a host's policy, everyone may do anything. `AUTH_MODE=idp` is refused, `CYBERISMO_OVERLAY_URL` and `CYBERISMO_OVERLAY_TOKEN` are not read, and a host that embeds the server passes its policy to `createServer`; `cyberismo app` keeps the mock roles (#1833)
- `APP_EXTENSION_URL` is not read and the app loads no extension script; a host shows banners through notices (#1822)

### Features

- A host can show its own notices and the admins' announcements as banners under the toolbar; where the server keeps instance settings, admins set read-only switches and announcements for the instance and each project on an instance settings page (#1821)
- The app loads the editor, Mermaid and Vega only when a page needs them, and a site export grounds faster and uses less memory (#1832, #1834)

### Fixes

- Attachments whose file names are not Latin-1, such as macOS screenshots, are served instead of failing, and the editor no longer encodes attachment links twice (#1837)
- The field macro shows the display names of enum and list values in exports and the static site (#1835)
- The Docker image has fixes for known vulnerabilities, and no longer contains npm (#1852)

### Dependencies

- node-html-parser 9.0.22 and node-gyp 13.2.0, for patched indirect dependencies (#1839, #1840)

### Internal

- Design steps in the definition of done, security alert triage in the Dependabot triage skill, and a `/release` skill (#1818, #1831, #1838)

## [1.6.0] — 2026-12-09

### Highlights

The server now checks every request against an access policy that the data-handler enforces, and the app shows only what the policy allows. Changing template cards now needs the right to change the configuration (admins under the default policy), in the app and over MCP. Card content gets content styles, macro buttons a `variant` option, and Configuration a landing page. The schema version is now 9, so run `cyberismo migrate` on existing projects; it changes no files.

### Breaking changes

- Schema version 9: the `action`, `createCards` and `createLinks` macros take an optional `variant` option, and Cyberismo 1.5.0 and older can no longer open projects or modules at schema version 9; run `cyberismo migrate` to upgrade (no files change), and upgrade every user of a shared project or module before committing the bump (#1829)
- Under the default policy, only admins can change template cards (content, fields, links stored on them, attachments, rank, move, delete, cards created under them) or look up hubs and importable modules; over MCP, editors are also refused the configuration tools the app already kept from them (#1764, #1765, #1802, #1804, #1805, #1806)
- Links between a project card and a template card are refused, and an existing one can no longer be edited, only removed (#1790)
- CLI `edit <cardKey> [file]` sets the card's content from a file or stdin instead of opening an editor; CLI JSON output and MCP `get_card` no longer carry disk paths (#1753)
- MCP: `delete_resource` takes plural resource types, and `get_card` no longer returns `calculations` (#1752, #1756)

### Features

- Hosts can plug in their own access policy: every data-handler operation is checked against the permits of the handle it runs on (#1762, #1763)
- The project list reports what the policy lets the user do, and an open project follows a freeze or a changed grant within about 30 seconds, without a reload (#1800, #1803)
- Content styles for card content from AsciiDoc roles: tones on example and open blocks, badges, a grid of cards and a row of buttons; the `createCards`, `action` and `createLinks` buttons take a `variant` (solid, outlined, soft or plain) (#1820)
- Configuration opens on a landing page with the project's details and a tile for each resource type, with counts for the project and its modules (#1737)

### Fixes

- Renaming a resource no longer rewrites references to other resources whose names start with its name (#1789)
- A cached `@daysSince` result expires when its day count changes, instead of staying until the next write or restart (#1794)
- When the open card is hidden in the tree, the tree selects its lowest visible ancestor instead of collapsing (#1826)
- The app follows the project to its new prefix after a rename (#1783)
- Resource lists come in one order everywhere, the single-binary CLI included: the project's own resources first, then each module's, by name (#1759)
- Hidden cards are left out of the card tree the same way in the app, the static site, exports and MCP (#1754)
- An xref inside a mermaid diagram stays diagram text (#1755)
- A module whose configuration cannot be read no longer breaks the Configuration tree; the CLI acts as "Local user" when git has no identity (#1757)

### Dependencies

- 7 dependency updates, including pnpm 12.27.0, react-arborist 5 (with a fix for dragging attachments into the content editor in Firefox) and patched indirect dependencies (#1793, #1796, #1798, #1808, #1809, #1812, #1827)

### Internal

- The backend API the app uses: one route per card write, a route of its own for the prefix rename, the user's actions in the project list, and `permission-denied` refusals (#1717, #1718, #1801)
- The backend's routes call one data-handler operation each, and its pass-through services are gone; several writes became single writes (#1719, #1720, #1721, #1722, #1758, #1760, #1761)
- Pull request builds: timing of CLI commands, a comment on how to try the `cyberismo-dev` build, report scripts for older branches, bot detection, and the node-clingo smoke tests (#1815, #1816, #1824, #1825, #1828)
- Dependabot updates GitHub Actions; the docs site builds with CLI 1.5.0 (#1791, #1795)
- A definition of done, a skill for triaging Dependabot PRs, and the built-in code review in review-pr (#1724, #1792, #1811)
- e2e test fixes (#1784, #1786, #1787)

## [1.5.0] — 2026-12-02

### Highlights

Report templates can now place buttons with the new `{{#action}}` macro: a click runs logic programs that create, move, link, label, rank, transition or edit cards in one write. `cyberismo mcp` serves the MCP server over stdio, so AI agents can use a project without a running `cyberismo app`. The schema version is now 8, so run `cyberismo migrate` on existing projects; it renames the `clingoEscape` helper to `logicEscape` in your templates.

### Breaking changes

- The `clingoEscape` Handlebars helper is now `logicEscape`; `cyberismo migrate` rewrites calls in report and graph view templates (#1741, #1780)
- `templateCardKey` facts hold the template card key as a constant instead of a string, so rules can match it against card keys directly; rules that compare it to a quoted string must drop the quotes (#1707)
- Schema version 8: projects can no longer be opened by older Cyberismo versions; run `cyberismo migrate` to upgrade (#1780)
- In static renders (PDF export, query and export APIs), `vega` charts no longer load data from URLs or files; put the data in the spec's `values` (#1768)
- Local module installs refuse modules that contain symbolic links, and cloned projects and modules check symlinks out as plain files (#1774)
- Every `cardsConfig.json` is validated when read, so a project or module with an invalid prefix or name is refused (#1773)

### Features

- New `{{#action}}` macro for report templates: a button that runs logic programs whose effects (create, move, setField, setContent, copyContent, addLabel, removeLabel, addLink, removeLink, transition, rank, rankFirst) are checked and applied as one write; created cards are listed as links (#1730, #1732, #1733)
- Transition and creation hooks run through the same checks and write path as actions (#1731)
- `cyberismo mcp` serves the MCP server over stdio, so MCP clients can start it themselves (#1704)
- Enum, boolean, list, date and dateTime fields have a "Clear" button; the "None" option of enum and boolean editors is gone (#1709)
- A checklist with the role `steps` is shown as numbered steps, with the next open step highlighted (#1735)
- Corners, spacing and the selected row in the sidebar trees look the same across the app (#1725)

### Fixes

- A field change refreshes every card on screen, so field macros that show another card update without a reload (#1742)
- "View workflow" and the other resource views work for resources that come from modules (#1708)
- MCP `run_graph` and `run_query` work; `run_graph` returns SVG with the right type (#1700)
- MCP tools reject arguments they don't declare instead of ignoring them (#1699)
- MCP `update_file_resource` can be called by clients, and editing an unknown key names the editable keys (#1701)
- Module paths always stay inside their folder under `.cards/modules/` (#1773)
- Clicks on cards in the navigation tree are no longer lost (#1769)
- Scrolling is instant when the system asks for reduced motion (#1771)
- Logic queries inside one write see the card changes made earlier in that write (#1727)

### Dependencies

- 8 dependency updates (#1744, #1745, #1746, #1747, #1748, #1749, #1750, #1751)

### Internal

- The project's logic programs sit behind a logic backend port (#1676)
- Interactive macros reach the app as referenced content parts (#1740)
- `cyberismo-dev`, a single-binary build of a pull request's CLI, and its installer (#1697, #1715, #1736, #1739, #1778)
- docs.cyberismo.com is built from the docs project and the base module (#1705, #1712)
- Review agents and the review-pr skill (#1706, #1710)
- CI: git long paths and copied packages on Windows, Docker layer cache only from main, test timeouts and settling of parallel file operations (#1713, #1714, #1770, #1775, #1776)
- Removed `.github/CODEOWNERS` (#1743)

## [1.4.0] — 2026-11-19

### Highlights

The new `{{#createLinks}}` macro adds a button that lists the results of a query and links the cards or external items you pick in one go. Exports now cover the subtree of the card they start from and can include hidden cards on request, and links to cards outside an export become plain text with a warning instead of dead links. The schema version is now 7, so run `cyberismo migrate` on existing projects (no files change).

### Features

- New `{{#createLinks}}` macro: a button that opens a searchable list of query results and creates a link to each item you check, with an optional description; insert it from the toolbar under Insert macro → Create links (#1686, #1698)
- Exports cover the subtree of the card they start from; from a hidden card the whole subtree is exported (#1692)
- Exports can include hidden cards with `--include-hidden` on the CLI or "Include hidden cards" in the export dialogs; they appear in the content but stay out of navigation, and in the PDF they are unnumbered and left out of the table of contents (#1694)
- In PDF and static site exports, links to cards outside the export become plain text, with one warning per target card (#1695)
- Hidden cards now show breadcrumbs and can be picked as link targets; navigation still hides them (#1691)
- The attachments panel is always shown, collapsible like the policy checks, so readers can download attachments too (#1647)
- The static site export includes every attachment of each exported card, not only images (#1672)
- Schema version 7: projects that use the createLinks macro can no longer be opened by older Cyberismo versions; run `cyberismo migrate` to upgrade (no file changes)

### Fixes

- Editor drafts survive crossing a layout breakpoint and failed background refreshes; a failed refresh shows a notice instead of replacing the view (#1690)
- The card body stays mounted while changed content re-converts, so the selection and scroll position are kept (#1689)
- `cyberismo export pdf <file> <key> -r` exports the card's subtree; before, `-r` was ignored and only that card was exported (#1694)
- `cyberismo preview` serves files whose names contain reserved characters such as `#`, `&`, `+` or `?` (#1674)
- Exported `.jpg` attachments keep their file name (#1672)
- Dragging an attachment into the editor works in Chrome (#1679)
- Only files directly in a card's attachment folder are listed as attachments; a subfolder no longer shows up as an attachment that can't be removed (#1671)
- PDF exports started below the top level get correct heading levels, and macros are evaluated in all cards of an adoc export (#1692)

### Internal

- Backend errors reach a central error handler and are answered with typed status codes (#1678)
- End-to-end export tests (#1696)

## [1.3.1] — 2026-11-11

### Highlights

A patch release with two fixes: the app no longer goes blank after a rebuild because the browser cached an old `index.html`, and links that have a description can be removed again.

### Fixes

- A cached `index.html` no longer blanks the app after a rebuild (#1684)
- Links that have a description can be removed (#1683)

## [1.3.0] — 2026-11-10

### Highlights

Card content can now show and edit card fields in place with the new `{{#field}}` macro: it works on the card it sits in or, with `cardKey`, on another card, and the editor toolbar has a Field button to insert it. Modules can ship skills that projects pick up automatically, and the schema version is now 6, so run `cyberismo migrate` on existing projects (no files change).

### Features

- New `{{#field}}` macro shows and edits a field of the card it sits in, as a row or inline in text and tables (#1655)
- The field macro can target another card with `cardKey`; edits refresh every mounted card that depends on it (#1657)
- A "Field" button in the editor toolbar inserts the field macro (#1666)
- Skills shipped by modules are now available in projects that use the module (#1669)
- Improved AsciiDoc table layout (#1639)
- Schema version 6: projects that use the field macro can no longer be opened by older Cyberismo versions; run `cyberismo migrate` to upgrade (no file changes)

### Fixes

- `#include` is disabled in logic programs (#1677)
- An empty string is treated as no value for custom fields (#1653)
- An override with nothing calculated is shown as a regular field (#1640)
- Query output no longer pollutes `Object.prototype` (#1651)
- Module seal entries that target resources outside the module are skipped (#1648)
- The server binds directly and retries the next port when one is taken (#1644)
- Graphviz nodes are declared before edges so tree order is kept (#1668)
- Only server faults are logged, not client errors (#1675)

### Dependencies

- 7 dependency updates (#1658–#1663, #1665)

### Internal

- API refactor: per-actor workspaces, domain façades and a new data-handler layout (#1633, #1634, #1637)
- Card read split into data, content and source routes (#1654)
- SPDX headers on all source files, a header check in lint, and the `AGPL-3.0-only` identifier in package licence fields
- Publish workflow runs only on a CLI version change
- CodeQL alert fixes in tests and an e2e save-shortcut fix (#1645, #1646)

## [1.2.0] — 2026-10-14

### Highlights

Module versions are now managed from the app: project settings show each module's installed version and declared range, admins can check for updates, and a new Install / Change version dialog replaces Add module. On the CLI, the module commands now live under `cyberismo module` (`install`, `update`, `list`, `remove`), and `cyberismo module update --dry-run` previews an update before you apply it. Collaboration is live as well: an open card now refreshes when someone else edits it, and presence comes over a single, authorization-bounded event stream per tab.

### Breaking changes

- The "Open in editor" attachment action, its backend route and the `attachmentEditors` user preference are gone because they allowed command injection through attachment filenames — use "Save copy" instead, and remove `attachmentEditors` from your preferences (#1631)
- `cyberismo check-updates` no longer applies updates. It is now a hidden alias for `cyberismo module update --dry-run`, and a blocked plan exits 1 — run `cyberismo module update` to apply (#1606)
- `fields/5` and `fields/7` now output through `resultField/3`: attributes are always shown, `select` no longer filters them, built-in names such as `progress` come back as `shortText` strings and sort lexicographically, and rules can no longer read them back as `field/3` — use `resultField/4` when you need typed values (#1617)
- Queries should output computed attributes with the new `resultField/3` instead of writing `field/3` or `dataType/3`; the core queries have been migrated — update custom queries and reports that write knowledge-layer predicates (#1608, #1609, #1597)
- `cyberismo rename` refuses to run once a project has a version unless you pass `--force`, and module consumers refuse an update whose card key prefix no longer matches the module name — treat a prefix change as publishing a new module (#1600)
- `cyberismo export site` and `main.js --export` exit 1 when any project reports errors — adjust any scripts that relied on exit 0 (#1610)
- `cyberismo create version` refuses a version bump that is too small for the changes in the configuration log (migratable changes need a minor bump, breaking ones need a major) — choose the bump it reports (#1572)
- CLI `calc run` and `report` now run in the new `commandLine` execution context instead of an invalid `app` context — add `commandLine` rules where CLI output should match `localApp` (#1632)

### Features

- Module versions in project settings: installed version, declared range and Check for updates (#1613)
- Install / Change version dialog for modules, with pin, minor and major bindings (#1614)
- Backend endpoints for module versions, update plans and declared ranges (#1612, #1605)
- `cyberismo module update --dry-run` prints the full update plan without applying it (#1606)
- Module commands are grouped under `cyberismo module install|update|list|remove`; the old spellings still work but print a deprecation warning (#1571)
- An open card refreshes when someone else writes to it, with a toast if you are editing it (#1587)
- Read-only access when using an overlay (#1568)
- Skills can be edited and previewed in the configuration editor (#1502)
- The configuration editor picks up changes saved elsewhere unless you have unsaved edits (#1551)
- Startup and site export errors are grouped by project, and one broken project no longer stops the others from loading (#1610)
- PDF export is quieter and faster, and a card that leaves a block open no longer breaks the cards after it (#1601)
- Card AsciiDoc is rendered in the browser in secure mode instead of on the backend (#1583)
- Card view uses a single scroll container (#1525)
- The release now ships an SBOM (#1596, #1616)

### Fixes

- Vega charts render under a Content Security Policy that does not allow `unsafe-eval` (#1602)
- Validation works on Node 24.20+ (ajv replaces jsonschema); validation error messages are worded differently (#1579)
- Instantiating a template no longer corrupts the template's card ranks, plus other card correctness fixes (#1563)
- Moving cards and instantiating templates is atomic: a partial failure leaves nothing behind (#1570)
- Version-conflict messages no longer suggest a module version that might not work (#1604)
- Faster detection of conflicting field values (#1540)
- Fixed HTTP requests after the Undici update (#1574)
- The docs site serves the app shell as its 404 page instead of redirecting (#1547)

### Dependencies

- 15 dependency updates (#1554–#1561, #1620–#1626)

### Internal

- Card storage refactor: a CardTree per container, split card read API, cache indexes and lazy-loaded SVG rendering (#1562, #1564, #1565, #1567, #1569, #1581)
- Calculation logic cleanups: `policyCheckFailure` widening moved into base.lp (#1598)
- Opt-in mock-auth identity roster for development (#1585); presence feature flag removed (#1591)
- Upgrade to pnpm 11, then pnpm 12 (#1548, #1629)
- Documentation restructure and skills documentation (#1553, #1504)
- PR template and secure coding guidelines (#1590)
- e2e flake fixes (#1566, #1584)

## [1.1.2] — 2026-08-21

### Highlights

Editing got less lossy and calculations got faster: inline card edits now save when you click away instead of being discarded, the app reopens the page you last visited in each project, and Clingo no longer re-parses logic programs that haven't changed between edits — lifting solver throughput toward the physical core count. This release also actually delivers the Clingo 5.8.1 upgrade: 1.1.1 claimed node-clingo 1.8.0 but its pinned platform binaries were never bumped past 1.7.0, so the new solver never reached installs until now. `cyberismo migrate` is simpler and stricter in exchange: it always migrates to the latest schema version, and its target-version argument, `--backup` and `--timeout` options are gone, with Git as the recovery mechanism and `cyberismo validate` as the validation step.

### Breaking changes

- `cyberismo migrate` no longer accepts a target `[version]` argument and always migrates to the latest schema version — drop the argument from any scripted invocation (#1543)
- `cyberismo migrate` dropped `-b, --backup <directory>` and `-t, --timeout <minutes>` — commit or stash before migrating and recover through Git, then run `cyberismo validate` instead of relying on the removed pre/post-validation (#1543)

### Features

- Transitive modules now float to the newest version allowed by the dependency closure instead of preferring the installed one; declare a module as a root dependency to pin it (#1549)
- New `--autopush` flag on the root command and `cyberismo app` pushes autocommitted changes to the remote, alongside broader SaaS git support (#1541)
- The app remembers the last visited page per project and returns you there when you reopen it (#1524)

### Fixes

- Inline edits in the card view now save on focus loss instead of being cancelled (#1530)
- Calculations no longer re-parse unchanged logic programs on every edit, and a per-program AST replay lock lets Clingo reach roughly the physical core count (#1546)
- The prebuilt native packages now match the `@cyberismo/node-clingo` version, so the Clingo 5.8.1 upgrade actually reaches installs — 1.1.1 published node-clingo 1.8.0 while its `optionalDependencies` still pinned the 1.7.0 platform binaries, so installs kept resolving the older native build (#1546, #1531)

### Internal

- Replaced the worker-based migration executor with a simple in-process chain runner; `migrate` no longer loads the project tree it is about to migrate (#1543)
- `@cyberismo/migrations` is now self-contained, deriving `SCHEMA_VERSION` from the migration registry at runtime instead of a generated `version.json` in the assets package (#1544)
- Characterized the migration chain runner with tests ahead of the refactor (#1542)
- Updated the documentation about module updates and versioning (#1537)
- Removed a superfluous trailing constructor argument flagged by code scanning (#1536)

## [1.1.1] — 2026-08-14

### Highlights

A patch release that restores calculation performance. The calculated-field override support added in 1.1.0 left a generic rule in `base.lp` that made every `not field(...)` condition in every calculation undecidable at grounding time; the rule is now generated per calculated field name instead, so grounding is fast again.

### Fixes

- Calculations no longer slow down from the generic calculated-field rule in `base.lp` — the `fieldCalculated` → `field` bridge is now generated per field name (#1538)

## [1.1.0] — 2026-08-13

### Highlights

Cyberismo projects can now teach AI agents how to work with them: a new `skill` resource type carries project-specific instructions, and agents discover the currently enabled ones over MCP — point Claude Code at a project with `cyberismo install-skills` and it picks up the project's own guidance. Module updates also became trustworthy: a real constraint solver resolves module versions across the whole dependency closure, and breaking changes recorded by a module publisher are now replayed into your project automatically on update.

### Breaking changes

- The tool now requires the project schema version to match its own rather than prompting for migrations; run `cyberismo migrate` after upgrading. Importing or updating a module whose schema is newer than your tool now fails with an explicit error — upgrade the CLI instead (#1533)
- Project schema bumped 4 → 5, dropping the obsolete single-version `migrationLog_<version>.jsonl` snapshots that the replay system no longer reads; run `cyberismo migrate` (the migration is idempotent and leaves projects without those files untouched) (#1468)
- Module version resolution now refuses an incoherent set with an explained conflict instead of silently taking the first-encountered version — projects whose module version ranges are incompatible must widen or align them before `import` / `update` will succeed (#1474)
- A project that imports modules without declaring a version is now treated as depending on `1.x`; declare an explicit range if you rely on a different major (#1532)

### Features

- New `skill` resource type stored in `.cards/local/skills`, with full CLI management (`create` / `show` / `list` / `remove`, plus rename and edit) (#1473)
- Agents can discover a project's enabled skills over MCP via the `list_skills` and `get_skill` tools, with enablement driven by the project's own logic programs (#1475)
- Each enabled skill is also exposed as an MCP prompt, so clients can list and inject skill context before an agent starts reasoning (#1489)
- New `cyberismo install-skills` command installs the skill-discovery bootstrap skill and MCP server configuration for an agent, idempotently (#1476)
- Module version resolution is now a backtracking constraint solver over the installed closure, shared by `check-updates` and the `import` / `update` / `update-all` apply paths (#1474)
- Breaking changes recorded by a module are replayed into the consumer project on update, with downgrade, non-linear and chain-gap conflicts detected up front (#1467, #1466)
- A module's configuration-change log is sealed on every minor and major version bump, so consumers can replay those changes on update (#1464)
- Calculated fields can now be overridden per card; calculations should emit `fieldCalculated` facts instead of setting `field` directly, though existing calculations keep working (#1491)
- New built-in `urlPath` calculated field for cards (#1528)
- `onTransitionExecuteTransition` side effects now run, both when creating a card and when transitioning it; a failed side effect does not fail the main request, and cycles are prevented (#1487)
- Hubs can be managed from the configuration UI (#1457)
- The report macro works without a logic program query, and new math helpers allow inline computation in report templates (#1460)
- Calculation logic programs are now validated before use, so a runaway calculation can no longer take down the backend (#1490)
- `validate` now attributes problems to the offending file or card and collects them all instead of stopping at the first bad resource name or macro (#1522)
- Service accounts can authenticate against the APIs (#1465)
- SaaS Git service support (#1454)
- The configuration editor tree gained a "back to cards" button (#1523)
- A content security policy now restricts embedded iframes to YouTube and Vimeo (#1526)

### Fixes

- `validate` no longer errors on missing or dormant custom-field values (#1496)
- Internal app links no longer render as doubled absolute URLs (#1513)
- Missing items in the navigation tree now appear (#1515)
- The template card editor no longer shows the wrong create button (#1503)
- Inline editors no longer break when navigating between cards (#1519)
- Always show the card-content edit button (#1521)
- The configuration resource tree is revalidated after a template card is deleted (#1520)

### Dependencies

- Clingo updated to 5.8.1 (#1531)
- undici bumped to 7.28.0 for a security advisory (#1472)
- 19 dependency updates from Dependabot

### Internal

- Mutation handling refactored into a declarative routing registry, with cascade and deletion policy moved into the handlers (#1462, #1441)
- Module metadata can be read at arbitrary versions, backing the new resolution engine (#1493)
- End-to-end tests for module-update replay (#1469)
- Dependency license allowlist check in CI (#1463)
- Fixed a `pnpm dev` startup race and enabled incremental builds for most packages (#1488)
- Updated `AGENTS.md` (#1486) and CODEOWNERS (#1501)

## [1.0.0] — 2026-06-15

### Highlights

Role-based permissions now gate the UI — readers and editors see only the actions available to them while admin-only mutations are hidden. Users can also create new projects without the CLI via a "New Project" button in the projects view.

### Breaking changes

- Transition names within a workflow are now validated to be unique; projects with duplicate transition names will fail `cyberismo validate`. Rename duplicate transitions in your workflow files to resolve. (#1437)

### Features

- Role-based permissions gate card and config UI by role — readers/editors can view configuration while mutations stay admin-only (#1312)
- New "New Project" button in the projects view lets you initialize or clone a project without the CLI (#1431)
- Project description and category are now editable from the configuration view (#1451)
- Template card metadata fields are now editable (#1448)

### Fixes

- Fix graph macro duplicating SVG controls on the screen (#1456)
- Fix broken xref macro warning rendering in the middle of text (#1455)
- Show a clear validation error when a `shortText` value exceeds the length limit (#1450)
- Remove the "Status: " prefix from workflow transition buttons (#1449)
- Fix attachment upload bug (#1442)
- Fix null Boolean field incorrectly shown as "No" (#1436)
- Fix outdated facts displayed in the card logic program view (#1435)
- Fix template card creation from the Create menu (#1434)

### Internal

- Enable ccache in devcontainer for faster builds (#1440)
- Install Playwright browsers in devcontainer post-create (#1438)
- Pin third-party GitHub Actions to commit hashes (#1433)
- Fix useless conditional identified by code scanning alert #248 (#1432)

## [0.0.27] — 2026-06-04

### Highlights

This release adds the first version of `git push` directly from the CLI, includes workflow state in PDF exports, and fixes several UI layout issues on narrow screens and mobile.

### Features

- Add first version of git push functionality (#1397)
- Add workflow state to PDF export (#1395)
- Improve TOC and notifications & checks responsivity (#1425)
- Improve SVG viewer controls on mobile (#1383)

### Fixes

- Fix image overlay buttons overlap (#1430)
- Hide export project option in exported static site (#1393)
- Pre-render workflow graphs for static site export (#1391)
- Prevent card content edit button overlap on narrow screens (#1378)

### Dependencies

- Security: update `tar` to patch CVE-2026-29786 (hardlink path traversal, high severity) (#1369)
- 8 dependency updates (#1334, #1399, #1419, #1421, #1422, #1426, #1427, #1428)

### Internal

- Replace Cypress with Playwright for E2E tests (#1398)
- Add CODEOWNERS file (#1394)
- Skip Docker build if already published (#1384)
- Improve Dependabot grouping (#1418)
- Add descriptions for docs project resources (#1396)
- Update docs to application version 0.0.26 (#1388, #1389)

## [0.0.26] — 2026-05-28

### Highlights

Fixes native AsciiDoc cross-reference link resolution across card rendering, PDF export, and the MCP server.

### Fixes

- Fix native AsciiDoc xref links in card rendering, PDF export, and MCP render (#1380).

## [0.0.25] — 2026-05-27

### Highlights

Inline editing for card metadata, links, and content transforms the card editing experience, while full multi-project support now lets you work across multiple projects in a single application instance. Node.js 22 is now the minimum required version.

### Breaking changes

- Node.js >=22 is now required by all published packages. Upgrade to Node.js 22 LTS before updating (#1377).

### Features

- Inline editing for card metadata, links, and content — edit fields, links, and markdown directly in the card view without opening a separate editor (#1355).
- Multi-project support: project selection modal, per-project navigation, and multi-project API and MCP server (#1352).
- Allow autocommit for SaaS deployments (#1381).
- Make static sites usable on mobile (#1367).
- Allow template card moves (#1356).
- Set `lastupdated` and `labels` as the default always-visible card fields (#1361).

### Fixes

- Fix HTML injection vulnerability in Mermaid `classDef` (upgrade to 11.15.0) (#1376).
- Fix postcss XSS vulnerability in Vite (upgrade to 8.0.14, GHSA-qx2v-qp2m-jg93) (#1374).
- Fix prototype pollution vulnerability in axios (upgrade to v1.16.1) (#1368).
- Fix application becoming unresponsive (jam) (#1360).
- Fix static API paths to support multiproject (#1359).
- Remove presence indicator from local environment (#1362).

### Dependencies

- Bump `hono` from 4.12.14 to 4.12.18 (#1366).

### Internal

- Move docs under main repo (#1365).
- Update docs installation guide (#1379).
- Remove vega-selections override and rely on standard resolution (#1370).
- Scope card logic program helper to results for improved Clingo grounder performance (#1358).
- Simplify enum and list definitions in the query language for improved performance (#1357).
- Fix GitHub release job missing repo context (#1350).

## [0.0.24] — 2026-05-07

### Highlights

Module system rewrite with semver-based version pinning and a new `cyberismo check-updates` command for discovering available module updates. The workflow editor now renders state-machine diagrams, card content supports Mermaid, and project/card-level PDF export ships.

### Breaking changes

- `cardsConfig.json`: `modules[].branch` is removed; use `modules[].version` (semver version or range, e.g. `"1.0.0"`, `"^1.0.0"`). Omit to accept any version. A v4 migration converts existing configs automatically (#1308, #1347).
- `cardsConfig.json`: `modules[].name` is now validated as `^[a-z]+$`, length 3–10 (#1308).
- `cyberismo import module`: the positional `[branch]` argument is removed. Pass `source@version` instead, e.g. `my-module@main` or `my-module@^1.0.0` (#1308).

### Features

- New `cyberismo check-updates [moduleName]` command queries each installed module's remote source and prints a per-module `installed → latest` table, with interactive prompts to apply auto-updatable updates (#1308).
- New `cyberismo show modules` and `cyberismo show module <name>` commands; `cyberismo show project` now lists installed modules with their versions (#1308).
- Workflow editor renders the workflow as a state-machine diagram (#1316).
- Mermaid diagram support in card content (#1288).
- Project- and card-level PDF export with persistent progress notifications (#1294).
- TreeMenu UX and drag-and-drop reliability improvements (#1068).

### Fixes

- Prevent path traversal when deleting an attachment (#1310).
- Stay in the configuration editor after deleting a template card (#1318).
- Name the parent module in errors when removing, updating, or checking transitive-only modules (#1348).

### Dependencies

- 19 dependency updates, including TypeScript 5.9 → 6.0 (#1342), esbuild 0.27 → 0.28 (#1327), `@vitejs/plugin-react` 5 → 6 (#1325), and bumps for `hono`, `react-router`, `react-hook-form`, `dompurify`, `jose`, `i18next`, `@modelcontextprotocol/sdk`, `@inquirer/confirm`, `simple-git`, `@codemirror/view`, `@viz-js/viz`, `rollup-plugin-license`, `@uiw/codemirror-theme-vscode`, `@hono/node-server`, `prettier`, and grouped React deps (#1313, #1314, #1315, #1323, #1326, #1328, #1329, #1330, #1333, #1335, #1336, #1337, #1338, #1339, #1340, #1341).

### Internal

- New unified `publish.yml` release pipeline: PRs touching `tools/cli/package.json` dry-run against Verdaccio; pushes to `main` publish to npm and Docker Hub, tag, and create a GitHub release. Switched to native arm runners (#1346).
- `@cyberismo/node-clingo` now ships as per-platform npm packages instead of postinstall-downloaded prebuilds; native binaries install automatically via optional deps (#1320).
- Add `cyberismo` CLI setup to devcontainer post-create (#1307).
- Pre-build Clingo before CodeQL init so the submodule isn't analyzed (#1305).
- Skip a flaky test (#1344).
- Revert "Remove npm install from publish.yml" (#1302).
