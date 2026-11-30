---
name: disposabl-apps
description: Inspect, create, and manage Disposabl apps, deployments, pull request previews, and GitHub/Convex connections using the Disposabl MCP server.
---

# Manage Disposabl apps via MCP

Use the connected `disposabl` MCP server (`https://www.disposabl.dev/mcp`) when the user asks about their Disposabl account, apps, deployments, previews, or provider connections.

## Common workflows

1. **Check provider connections**
   - Call `connections_internal_status` to check whether GitHub and Convex are connected.
   - If a provider is missing, call `connections_github_internal_connect` or `connections_convex_internal_connect` and share the authorization link with the user.
2. **List or inspect apps and deployments**
   - Call `apps_internal_list` with `paginationOpts: { cursor: null, numItems: 20 }` to list the user's apps.
   - Call `apps_internal_get` with `{ appSlug }` to read an app's production URLs and per-platform build/update statuses (`web`, `android`, `ios`, `macos`, `claude-plugin`, `codex-plugin`).
3. **Create a new app**
   - Confirm both GitHub and Convex are connected first.
   - Call `apps_internal_create` with `{ appSlug, appName }` to provision the GitHub repository, Convex project, and GitHub Actions publish secret.
4. **Inspect pull request previews**
   - Call `previews_internal_list` with `{ appSlug, paginationOpts: { cursor: null, numItems: 20 } }` or `previews_internal_get` with `{ previewSlug }` to inspect preview deployments.
5. **Run workspace coding turns**
   - Use `agent_internal_sendMessage` and `agent_internal_getMessages` to start or follow a Disposabl coding turn for an app.
