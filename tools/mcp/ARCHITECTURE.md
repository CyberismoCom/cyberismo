# mcp architecture

The Model Context Protocol adapter over `@cyberismo/data-handler`. It exposes
Workspace operations as MCP tools, resources and prompts for agents, and is
hosted by the backend (`backend/src/routes/mcp/`). It holds no project rules;
those live in data-handler.

## Structure

| Folder / file            | What it is                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------- |
| `server.ts`              | `createMcpServer`: builds the server and registers tools, resources and prompts.                   |
| `index.ts`               | Public surface: `createMcpServer`, `McpServerOptions`, `McpUser`.                                  |
| `tools/`                 | Tool definitions (`index.ts`) and shared zod input schemas (`sharedSchemas.ts`).                   |
| `resources/`, `prompts/` | MCP resources and prompts (`index.ts` each).                                                       |
| `lib/`                   | `resolve-project.ts` (project, workspace, `McpUser`), `render.ts` (result text), `mcp-helpers.ts`. |

## Dependencies

- May use `@cyberismo/data-handler` (root entry), `@cyberismo/model` and `@cyberismo/node-common/log` (for its log context). Never `@cyberismo/backend` (it depends on mcp) or `@cyberismo/cli`.
- Inside: `tools/`, `resources/`, `prompts/` use `lib/` and not each other; only `server.ts` imports them.
- No `node:fs`, `node:child_process` or git in `src/`: all I/O goes through the Workspace.
- Enforced: `package.json` workspace dependencies (pnpm resolves only declared packages) and data-handler's `exports`. Inside rules are checked in review, not linted.

## Key concepts and invariants

- Adapter only: tool input -> Workspace call -> rendered text for an agent. No business rules or defaults.
- Never prints: over stdio, stdout carries the protocol (eslint `no-console`). An operation's warnings go in the tool result.
- The acting user comes from `McpUser` via `resolve-project.ts`; a tool never picks a project on its own.
- Authorization is data-handler's. The host puts in `McpUser.permits` what the user may do in each project, and every handle is opened with it, so a call the user may not make fails as a tool error from data-handler's `ActionDeniedError`. Who may connect is the host's to decide (the backend lets in those who may change cards); every connected user is offered the same tools. Listings (`list_projects`, the projects resource, the unknown-project hint) show a project to a user who may read it (`listedProjects`); prompts leave out projects the user may not read.
- Write tools go through the same Workspace operations as every other adapter, so they obey the same guards.
- A tool that writes a card by its key picks the facade of the card's container with `ws.cardsOf` (for a link, the card it is stored on): `ws.cards` (`cards.write`) for a project card, `ws.templateCards` (`configuration.write`) for a template card. The lookup needs `project.read`, so such a tool needs `project.read` as well.
- Adapter tests check mapping (input, Workspace call, rendered result), not domain behaviour.

## Testing

- Tool tests follow the backend rule (see Testing in `tools/backend/ARCHITECTURE.md`):
  a test checks the call to the data-handler operation and its arguments, the
  result's shape, and input-schema errors. Error rendering is tested once,
  through `toolError` in `test/helpers.test.ts`.

## Known debt

- `tools/index.ts` holds every tool in one file; `lib/render.ts` and `resources/index.ts` mix formatting with selection.
- Identity mapping (`McpUser`) is split with `backend/src/routes/mcp/`.
