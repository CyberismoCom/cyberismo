# app architecture

The React 19 + Vite + MUI Joy single-page frontend. It talks to the backend over
HTTP (SWR for fetching, Redux Toolkit for local state) and imports only
browser-safe types and code from `@cyberismo/model`. `@/*` maps to `src/*`.

## Structure

| Folder                        | What it is                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pages/`                      | Route-level screens; routes are declared in `routes.ts`.                                                               |
| `components/`                 | UI grouped by feature (`card/`, `changeset/`, `config-editors/`, `macros/`, `modals/`, ...); generic ones at the root. |
| `lib/api/`                    | SWR hooks and mutations per backend resource, plus `actions/`.                                                         |
| `lib/slices/`, `store.ts`     | Redux slices for cross-screen client state.                                                                            |
| `lib/hooks/`, `lib/auth/`     | Reusable hooks; roles and permission gating (`usePermissions`, `Gate`).                                                |
| `lib/contexts/`, `providers/` | React contexts and providers (event stream, modals, store).                                                            |
| `lib/` root, `locales/`       | Pure helpers; i18n strings (`en/translation.json`).                                                                    |

## Dependencies

- May use `@cyberismo/model` only. Never `@cyberismo/data-handler` or any other `@cyberismo/*`; the backend is reached over HTTP.
- Inside: `pages/` -> `components/` -> `lib/`, `providers/`; `lib/` imports no component or page.
- Enforced: `package.json` declares only `@cyberismo/model`, so pnpm resolves no other workspace package. An ESLint ban also catches relative paths into data-handler. Layer direction is checked in review.

## Key concepts and invariants

- The app renders and requests; project rules live in data-handler behind a backend endpoint.
- Server data comes through `lib/api/` hooks (SWR); Redux holds client state only.
- Permission-gated UI uses `lib/auth/`; the backend still enforces the role.
- User-visible strings live in `locales/`; e2e reads them from there.
- A changeset is a scope of its own: its pages are the project's pages under `/projects/:prefix/changesets/:id/`, and `projectApiPaths` reads and writes them through the changeset's API mount, so the SWR keys of a changeset and of its project never meet (`lib/changesetScope.ts`). Plain project URLs stay on the project. Every write of the app in a changeset, macros included, goes to the changeset by its URL. App links name their scope in the href: build them with `useScopedPath` (or `ScopedLink`), so that a link in a changeset opened in a new tab stays in it. A link that starts with `/cards` or `/configuration` without its scope still stays in the scope it is followed from in the app. The routes that manage changesets are in `changeSetApiPaths` and `lib/api/changesets.ts`.
- Routes: a changeset has the pages of the project and its review page, `/projects/:prefix/changesets/:id/review` (`pages/changesets/review.tsx`), declared in `routes.ts`. The app links to the review page only for a merged changeset; an open changeset is reviewed in the project view (see "Highlight changes" below). The layout shows `ChangeSetUnavailable` in place of the pages of a changeset that is merged, discarded or missing; the review page of a merged changeset still shows what it merged. A read under a closed changeset answers 410, which `loadError` treats as gone and SWR does not retry.
- Highlight changes: in an open changeset, the switch of the app bar makes the project view show the changes where they are, as tracked changes. The switch and the panel of all changes are kept for each changeset in the `changeReview` slice, which is persisted. `lib/trackedChanges.ts` orders the changes for "Next change" (configuration first, then the cards in tree order), puts deleted cards back in the tree and diffs the words of the card source; `lib/hooks/trackedChanges.ts` has the hooks. The parts are in `components/changeset/tracked/`: the bar under the app bar, the panel of all changes, the tree marks, and the banner, the attachments and the content of a changed card. The card view gets a `TrackedCard` (`useTrackedCard`) and passes it to `CardLayout`, which gives it to the metadata, link and content sections. A deleted card shows as the project has it, read-only (`DeletedCardView`). The URL names the change the user is at with `?change=`, and the page scrolls to the element whose `data-change-stop` has its id. Everything shown comes from the change list and the card diff of the backend.
- The changeset components are in `components/changeset/` (the parts of the review page, the stops and report of an update, merge and discard, and the alerts and merge state that the review page and the panel of all changes share). The scope button and the highlight switch of the app bar are in `components/ChangesetScopeButton.tsx`; the start and update dialogs are in `components/modals/`.
- In a changeset, a button that writes says so: its label comes from `useWriteLabel` (`lib/hooks/changeset.ts`).
- Events: `ProjectEventsProvider` follows the stream of the scope. In a changeset, the changeset's stream tells card changes and presence, and the project's stream tells the lifecycle of the changesets and the moves of the project. `refreshOnChangeSetEvent` and `refreshOnProjectUpdated` (`lib/api/changesets.ts`) bring the cache up to date from them. A card write in a changeset reads the changeset's summary again through its event, not through the write. `lib/api/agent-activity.ts` takes the writes of agents to the open card from the card events.
- An update of a changeset from the project is followed in the `changesetUpdate` slice, so that it outlives the page that started it: `UpdateChangesetModal`, mounted in the layout, shows its progress, its stops one change at a time, and its report, and the answers of a round go back in one update call (`lib/api/changesetUpdate.ts`, `lib/changesetUpdate.ts`). The report of the last update of each changeset is kept in session storage until the user closes it in the panel of all changes or on the review page. While a changeset updates, the backend refuses its writes as busy, and `useHasMinRole` gives everyone in it the reader role.
- Content parts render only from the `parts` sent with the content (the reference extension from `@cyberismo/model/parts/references`, used in `lib/asciidoc.ts`; `components/card/renderCardContent.tsx`); there is no generic HTML part.
- e2e (Playwright, `e2e/tests/`) covers user journeys; `__tests__/` (Vitest) covers units and non-trivial component logic.

## Design system

The look is MUI Joy with the overrides in `theme.ts`. Follow these rules:

- One corner: every rectangle uses `radius.sm` (`borderRadius: 'sm'`). Use `50%` only for circles. Cards, dialogs, and the buttons in cards get the corner from `theme.ts`.
- Spacing uses the 8px steps of Joy (`0.5`, `1`, `1.5`, `2`, `3`, `4`), never pixel strings. A nudge of 1 or 2px that aligns the contents of a control has a comment that says why.
- Forms: fields 24px apart (`Stack spacing={3}`), at most `FORM_FIELD_MAX_WIDTH` wide, with controls of size md. Section headings are `h4`, with 32px above and 16px below. Size sm is for dense rows: toolbars, tables, list rows, and the tree.
- Shadows only on what floats: menus, popovers, and dialogs.
- Colour comes from palette tokens, and workflow state from `getStateColor`. Set type with `level`, not `fontSize`.
- A change to what the app renders shows before and after screenshots in its pull request.

## Known debt

- `components/` root mixes generic and feature components; components call `lib/api/` directly; `lib/api/` also writes Redux state.
- `lib/utils.ts` and `lib/hooks/utils.ts` are catch-alls; state has three homes (`slices`, `contexts`/`providers`, `hooks/redux.ts`).
- Some components still set font sizes by hand. The workflow state colours and the primary button in the dark theme miss contrast targets.
