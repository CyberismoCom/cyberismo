# app architecture

The React 19 + Vite + MUI Joy single-page frontend. It talks to the backend over
HTTP (SWR for fetching, Redux Toolkit for local state) and imports only
browser-safe types and code from `@cyberismo/model`. `@/*` maps to `src/*`.

## Structure

| Folder                        | What it is                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `pages/`                      | Route-level screens; routes are declared in `routes.ts`.                                                 |
| `components/`                 | UI grouped by feature (`card/`, `config-editors/`, `macros/`, `modals/`, ...); generic ones at the root. |
| `lib/api/`                    | SWR hooks and mutations per backend resource, plus `actions/`.                                           |
| `lib/slices/`, `store.ts`     | Redux slices for cross-screen client state.                                                              |
| `lib/hooks/`, `lib/auth/`     | Reusable hooks; what the user may do (`useCan`, `Gate`).                                                 |
| `lib/contexts/`, `providers/` | React contexts and providers (event stream, modals, store).                                              |
| `lib/` root, `locales/`       | Pure helpers; i18n strings (`en/translation.json`).                                                      |

## Dependencies

- May use `@cyberismo/model` only. Never `@cyberismo/data-handler` or any other `@cyberismo/*`; the backend is reached over HTTP.
- Inside: `pages/` -> `components/` -> `lib/`, `providers/`; `lib/` imports no component or page.
- Enforced: `package.json` declares only `@cyberismo/model`, so pnpm resolves no other workspace package. An ESLint ban also catches relative paths into data-handler. Layer direction is checked in review.

## Key concepts and invariants

- The app renders and requests; project rules live in data-handler behind a backend endpoint.
- Server data comes through `lib/api/` hooks (SWR); Redux holds client state only.
- Permission-gated UI uses `lib/auth/`: `useCan(action)` answers from the actions the project list (`GET /api/projects`) reports for the project, which come from the backend's policy, never from the user's role. Controls that write a card ask `useCanWriteCard()`, whose action `CardWriteActionContext` sets: `cards.write`, or `configuration.write` under the template card editor, since a template's cards define the cards created from it. The list follows changes while the app runs: the project's event stream reconnects when the user's actions there change, and its `ready` carries them, and a request the policy refuses (a 403 `permission-denied` naming the action) reloads it. A static site's exported list allows only reading. The app only hides what the user may not do; data-handler enforces every request by the backend's policy.
- Notices are offered only where `/api/config`'s `features` says the server has them, as a host gave it a source. `NoticeBanner` shows one banner per sender, labelled as the host says (`from`): under the toolbar inside a project, the instance's notices and the project's (`/api/projects/:prefix/notices`); on the project selection page, the instance's only (`/api/notices`). The app keeps no settings of the instance; what is read-only is the host's policy's, which the app sees as the actions it is allowed.
- User-visible strings live in `locales/`; e2e reads them from there.
- Content parts render only from the `parts` sent with the content (the reference extension from `@cyberismo/model/parts/references`, used in `lib/asciidoc.ts`; `components/card/renderCardContent.tsx`); there is no generic HTML part.
- Large libraries that reading a card does not need load on demand: CodeMirror and the AsciiDoc toolbar through `components/code-editor`, Mermaid and Vega through `components/macros/lazy.tsx`. A static import of one of them from elsewhere puts it back in the entry chunk.
- A static site has no search server: `lib/search/` answers search and its filter menus in the browser from the project's exported index, with sqlite-wasm and model's query and hit code. `static-search.ts` is all the entry chunk holds; it loads `static-engine.ts` (sqlite-wasm, drizzle, the stemmer) and the index when the browser is idle, or when a search field is focused. The fields say "Loading search…" until then.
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
