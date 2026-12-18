---
name: mcp-apps
description: Share React UI components between the One app and MCP Apps (io.modelcontextprotocol/ui) so MCP tools render interactive widgets in Claude, ChatGPT, VS Code, and other MCP Apps hosts. Use whenever adding or updating an MCP-exposed query/mutation/action that has a corresponding UI view.
---

# Disposabl MCP Apps (`io.modelcontextprotocol/ui`)

Every Disposabl app can expose interactive **MCP Apps** alongside its normal MCP tools with zero extra servers. A tool declares `ui: "<name>"` in Convex, `@disposabl/kit` binds `_meta.ui.resourceUri` (`ui://<app>/<name>.html`) and serves the compiled single-file HTML via `resources/read` (`text/html;profile=mcp-app`) from `@convex-dev/static-hosting`.

Hosts that do not support MCP Apps automatically fall back to the tool's normal JSON/text response.

## 1. Split UI into a Pure View + Thin Adapters

Never import `one`, `one/ui`, `convex/react`, or `window`/`document` inside the shared component. Keep it pure React + standard HTML elements + CSS variables (`light-dark()`, `--ds-*`):

```text
apps/app/components/<domain>/
  <Feature>View.tsx        # Pure shared React component (props + callbacks only)
  <Feature>Screen.tsx      # One app wrapper (Convex hooks, One.Haptics, One.Linking, UI.*)
apps/app/mcp-apps/
  <widget-name>.web.tsx    # Thin MCP App entry (useApp, useHostStyles, callServerTool, openLink)
```

- **Must end in `.web.tsx`:** Putting the MCP entry at `apps/app/mcp-apps/<name>.web.tsx` keeps `one check` happy on native targets while still typechecking it against One's web preset.
- **Avoid heavy static assets in MCP bundles:** Pass optional slots like `renderCover` from `<Feature>Screen.tsx` for large local images so the single-file MCP HTML bundle stays fast and lightweight.
- **Use CSS container queries (`container-type: inline-size`):** MCP host iframes vary from narrow chat sidebars to full-width panes.
- **Avoid `100vh` / `100dvh` in MCP widgets:** Import `@disposabl/kit/client/mcp-app.css` (or a dedicated widget CSS file) instead of full-app shell stylesheets with `height: 100vh`, which can cause auto-resizing MCP iframes to loop.

## 2. Write the MCP App Wrapper (`apps/app/mcp-apps/<name>.web.tsx`)

Import the bridge helpers from `@disposabl/kit/client/mcp-app`:

```tsx
import {
  mountMcpApp,
  parseToolResult,
  useApp,
  useHostStyles,
} from '@disposabl/kit/client/mcp-app'
import '@disposabl/kit/client/mcp-app.css'
import { useCallback, useState } from 'react'
import { ItemsListView, type Item } from '../components/items/ItemsListView'

function ItemsMcpWidget() {
  const [items, setItems] = useState<Item[] | null>(null)

  const applyResult = useCallback((result: Parameters<typeof parseToolResult>[0]) => {
    const data = parseToolResult<Item[]>(result)
    if (Array.isArray(data)) setItems(data)
  }, [])

  const { app, isConnected, error } = useApp({
    appInfo: { name: 'Items', version: '0.1.0' },
    capabilities: {},
    onAppCreated: (instance) => {
      instance.ontoolresult = (result) => applyResult(result)
    },
  })

  useHostStyles(app, app?.getHostContext())

  if (error) return <div style={{ padding: 16 }}>Error: {error.message}</div>

  return (
    <ItemsListView
      items={items ?? []}
      loading={!isConnected}
      onRefresh={
        app
          ? async () => applyResult(await app.callServerTool({ name: 'items_list', arguments: {} }))
          : undefined
      }
      onOpenUrl={(url) => void app?.openLink({ url })}
    />
  )
}

mountMcpApp(<ItemsMcpWidget />)
```

Key rules:
- Always register `instance.ontoolresult = ...` inside `onAppCreated` (before connection completes).
- Always parse tool results with `parseToolResult<T>(result)` — Convex object returns populate `structuredContent`, whereas array/union returns (such as `apps_list`) arrive as JSON text in `content[0].text`.
- Call `useHostStyles(app, app?.getHostContext())` so host light/dark mode (`color-scheme`) and fonts synchronize automatically.
- Use `app.callServerTool({ name, arguments })` for interactive drill-downs or mutations (for example, `apps-list.web.tsx` handles both `apps_list` and `apps_get` in one widget).
- Use `app.openLink({ url })` instead of bare `window.open` when opening external links.

## 3. Bind the Widget to MCP Tools in Convex

Add `ui` to any `platform.internalQuery`, `platform.internalMutation`, or `platform.internalAction` with MCP enabled:

```ts
export const list = platform.internalQuery({
  platforms: true,
  ui: {
    resource: "items-list",
    title: "Items",
    description: "Interactive items list.",
  },
  description: "List your items.",
  args: { userId: v.id("users") },
  returns: v.array(itemValidator),
  handler: ...,
});

// Multiple tools can share the same widget by passing the resource name string:
export const get = platform.internalQuery({
  platforms: true,
  ui: "items-list",
  description: "Get one item.",
  args: { userId: v.id("users"), itemId: v.id("items") },
  returns: v.union(itemValidator, v.null()),
  handler: ...,
});
```

Ensure `packages/backend/convex/platformKeys.ts` passes `hosting: components.staticHosting` to `createPlatforms(...)` so `resources/read` serves `/_mcp-apps/<name>.html` from Convex static hosting.

## 4. Build and Verify

`bun run build` (and `packages/backend` `bun run deploy`) automatically runs `one export` followed by `packages/disposabl-kit/scripts/build-mcp-apps.ts`, outputting single-file HTML bundles to `apps/app/dist/static/_mcp-apps/<name>.html`.

Verify locally:
```sh
bun run --cwd apps/app build:mcp-apps
bun run check
bun run lint
```
