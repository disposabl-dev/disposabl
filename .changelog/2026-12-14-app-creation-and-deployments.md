---
date: 2026-12-14
title: App provisioning, native releases, and MCP consent
---

### web
- Simplified the MCP consent flow with an animated brand loader and cleaner permission summaries.
- Added GitHub and Convex connection verification before creating new apps.

### macos
- Packaged macOS releases as signed DMGs with an `Applications` shortcut for drag-and-drop installs.

### ios
- Validated app commits before publishing signed over-the-air updates and kept preview uploads bound to each workflow run.

### android
- Validated app commits before publishing signed Android releases and over-the-air updates.

### api
- Tracked GitHub Actions deployments and branch previews with direct native build uploads.
- Sealed personal GitHub tokens for private repositories and automated deploy secret provisioning.

### mcp
- Exposed app and deployment queries through the MCP server with scoped OAuth consent.
