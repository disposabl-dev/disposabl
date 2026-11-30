# Disposabl (Claude Code Plugin)

Build, deploy, and manage multi-platform Exact and Convex apps with Disposabl.

## Included capabilities

- **MCP Server**: `https://www.disposabl.dev/mcp` (Streamable HTTP)
- **Homepage**: https://www.disposabl.dev
- **Repository**: https://github.com/disposabl-dev/disposabl

### Skills

- `disposabl-apps`: Inspect, create, and manage Disposabl apps, deployments, pull request previews, and GitHub/Convex connections using the Disposabl MCP server.
- `disposabl-build-app`: Build and publish Disposabl apps from the agent sandbox, including optional pull request previews.

## Install

```sh
claude plugin marketplace add https://github.com/disposabl-dev/disposabl.git#agent-plugins
claude plugin install disposabl@disposabl
```

## Update

```sh
claude plugin marketplace update disposabl
claude plugin update disposabl@disposabl
```
