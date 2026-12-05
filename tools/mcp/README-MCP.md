# Cyberismo MCP Server

The Model Context Protocol (MCP) server allows AI assistants like Claude to interact directly with Cyberismo projects - reading cards, creating content, managing workflows, and more.

## Quick Start (HTTP)

The recommended approach is to use the HTTP MCP server, which runs as part of the Cyberismo backend:

```bash
# Start the backend with MCP support
cyberismo app
```

The MCP endpoint is now available at `http://localhost:3000/mcp`.

---

## Configuring Claude Code (HTTP)

Add the HTTP MCP server to your Claude Code settings. Create or edit `~/.claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "cyberismo": {
      "type": "http",
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

After configuration, restart Claude Code. The Cyberismo tools will be available to Claude.

**Note**: Ensure the Cyberismo backend is running (`cyberismo app`) before starting Claude Code.

---

## Configuring VS Code with GitHub Copilot (HTTP)

For VS Code with the Copilot extension, add MCP server configuration to `.vscode/mcp.json` in your project:

```json
{
  "servers": {
    "cyberismo": {
      "type": "http",
      "url": "http://localhost:3000/mcp"
    }
  }
}
```

After configuration, reload VS Code. Copilot Chat will have access to Cyberismo tools.

---

## Without the app (stdio)

`cyberismo mcp` serves the same server over stdio. The MCP client starts it as a child process, so `cyberismo app` does not need to run. In the `.mcp.json` of a project:

```json
{
  "mcpServers": {
    "cyberismo": {
      "command": "cyberismo",
      "args": ["mcp"]
    }
  }
}
```

The server opens the projects in the current folder, like `cyberismo app`. Options: `-p <path>` for another folder, `-w` to reload resources that change on disk, and `--autocommit` (before `mcp`) for git-backed writes. The tools act as the local user, with the name and email from the git configuration. This is the user that `cyberismo app` acts as, so an agent over stdio works in the changeset that the user made active in the app. The variables `CYBERISMO_CHANGESETS_DIR`, `CYBERISMO_CHANGESETS_MAX_OPEN` and `CYBERISMO_CHANGESETS_AUTOPUSH` set where changeset worktrees go, how many changesets stay open, and whether changeset writes are pushed, as for the backend. If the folder set in `CYBERISMO_CHANGESETS_DIR` cannot be used, the server does not start, and the error tells why. Standard output carries only protocol messages. Errors and other output go to standard error.

Use stdio when an agent works without a person at the keyboard, or when several agents work in parallel, each in its own folder or git worktree. Use the app when you also want to look at the projects in a browser.

Every stdio server acts as the same local user, and the changesets of a git repository, with the user's active one, are kept for the whole repository and not for each git worktree of it. So when one agent starts a changeset, the writes of all agents and of the app in that project go to it, also from another git worktree of the repository. Agents that work in parallel in git worktrees should therefore not start changesets.

---

## HTTP Protocol Details

The HTTP transport uses Server-Sent Events (SSE) for streaming:

| Method | Path       | Description                                      |
| ------ | ---------- | ------------------------------------------------ |
| POST   | `/mcp`     | Send MCP messages (initialize, tool calls, etc.) |
| GET    | `/mcp/sse` | SSE streaming for server-to-client messages      |
| DELETE | `/mcp`     | Close session                                    |

Sessions are managed via the `mcp-session-id` header returned after initialization.

### Custom Port

To run on a different port:

```bash
PORT=4000 cyberismo app
```

Then update your MCP configuration to use `http://localhost:4000/mcp`.

---

## Testing with MCP Inspector

The [MCP Inspector](https://github.com/modelcontextprotocol/inspector) is an interactive debugging tool for MCP servers.

### Testing the HTTP Server

Start the Cyberismo backend first, then run:

```bash
npx @modelcontextprotocol/inspector --server-url http://localhost:3000/mcp
```

This opens a web UI where you can:

- View available tools and resources
- Execute tools interactively
- Inspect request/response payloads
- Debug MCP communication

### Inspector Features

- **Tools Tab**: List all available tools, view their schemas, and execute them with custom parameters
- **Resources Tab**: Browse available resources and read their contents
- **Logs Tab**: View the raw MCP protocol messages for debugging

---

## Available Tools

The MCP server exposes the following tools:

### Card Operations

| Tool                 | Description                                                                        |
| -------------------- | ---------------------------------------------------------------------------------- |
| `get_card`           | Get detailed card info including rendered content, transitions, and field metadata |
| `list_cards`         | List all cards in the project hierarchy                                            |
| `create_card`        | Create a new card from a template                                                  |
| `edit_card_content`  | Update the AsciiDoc content of a card                                              |
| `edit_card_metadata` | Update a metadata field                                                            |
| `remove_card`        | Delete a card and its children                                                     |
| `move_card`          | Move a card to a new parent                                                        |
| `transition_card`    | Transition a card to a new workflow state                                          |

### Labels & Links

| Tool           | Description                     |
| -------------- | ------------------------------- |
| `create_label` | Add a label to a card           |
| `remove_label` | Remove a label from a card      |
| `create_link`  | Create a link between two cards |
| `remove_link`  | Remove a link between cards     |

### Attachments & Templates

| Tool                | Description                                 |
| ------------------- | ------------------------------------------- |
| `create_attachment` | Add an attachment to a card (max 10MB)      |
| `list_templates`    | List available templates for creating cards |

### Changesets

A changeset holds changes apart from the project until the user merges it. When the user has an active changeset in a project, every tool, resource and prompt of that project reads and writes the changeset, not the project, and `list_projects` names it. The user and their agents share the active changeset. Merging, discarding and reviewing a changeset are left to the user.

A connector always works in the project itself, so `start_changeset` refuses it. A project that is not in a git repository, or a server with changesets turned off, has no changesets: both tools then refuse the project.

| Tool              | Description                                                                    |
| ----------------- | ------------------------------------------------------------------------------ |
| `start_changeset` | Start a changeset in a project and make it the user's active one               |
| `get_changeset`   | Show the active changeset, or one by its id, and what it changes, card by card |

---

## Available Resources

Resources provide read-only access to project data:

| Resource     | URI                         | Description                   |
| ------------ | --------------------------- | ----------------------------- |
| Project info | `cyberismo:///project`      | Project metadata and settings |
| Card types   | `cyberismo:///card-types`   | All card type definitions     |
| Workflows    | `cyberismo:///workflows`    | All workflow definitions      |
| Field types  | `cyberismo:///field-types`  | All field type definitions    |
| Link types   | `cyberismo:///link-types`   | All link type definitions     |
| Templates    | `cyberismo:///templates`    | All template definitions      |
| Calculations | `cyberismo:///calculations` | All calculation definitions   |
| Reports      | `cyberismo:///reports`      | All report definitions        |

---

## Example Usage

Once configured, you can ask Claude or Copilot to interact with your Cyberismo project:

```
"List all the cards in the project"
"Create a new page card with the title 'Security Assessment'"
"Show me the details of card proj_abc123"
"Transition card proj_abc123 to 'In Review'"
"Add a label 'urgent' to card proj_abc123"
"What templates are available?"
```

---

## Developing

When adding/editing tools, you need to rebuild the project with `pnpm build`, and then run the application to update your MCP server with the latest tools.

VS code occasionally struggles to display the tools in the dropdown menu, but asking the agent to use a new tool seems to refresh the menu.

Using the MCP inspector is a good way to quickly verify what tools your MCP server is currently exposing

## Troubleshooting

### HTTP endpoint not responding

1. Ensure the backend is running: `cyberismo app`
2. Check the port (default 3000) isn't in use
3. Verify the URL in your MCP configuration matches the server
4. Check CORS settings if accessing from a different origin

### Tools not appearing

1. Restart Claude Code or VS Code after configuration changes
2. Check the config file path and JSON syntax
3. Verify the backend is running and accessible

### MCP Inspector connection issues

1. Ensure the server is running before starting inspector
2. Look at the inspector's console output for error messages
