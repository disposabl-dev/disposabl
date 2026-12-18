---
name: mcp-apps
description: Turn any React component in the One app into an interactive MCP App (io.modelcontextprotocol/ui) with a single `ui` line on a Convex MCP tool. Use whenever adding or updating an MCP-exposed query/mutation/action that has a UI component.
---

# Disposabl MCP Apps (`io.modelcontextprotocol/ui`)

Write your UI **once** in `apps/app/components/` using your app’s normal design system (`theme.css`, HTML elements, CSS variables). To render that component as an interactive **MCP App** inside Claude, ChatGPT, VS Code, or any other MCP Apps host, add **one `ui` line** to the Convex MCP function — `@disposabl/kit` automatically transforms the component into a self-contained single-file HTML bundle at build time and serves it from Convex static hosting via `resources/read` (`text/html;profile=mcp-app`).

Hosts that do not support MCP Apps automatically fall back to the tool’s normal JSON/text output.

## 1. Point Your Convex MCP Tool at the Component (1 line)

In any `platform.internalQuery`, `platform.internalMutation`, or `platform.internalAction` with MCP enabled, set `ui` to the component path under `apps/app/`:

```ts
export const list = platform.internalQuery({
  platforms: true,
  ui: "components/items/ItemsListView",
  description: "List your items.",
  args: { userId: v.id("users") },
  returns: v.array(itemValidator),
  handler: ...,
});

// Optional metadata object form (and multiple tools can share one component):
export const get = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/items/ItemsListView",
    title: "Items",
    description: "Interactive items viewer.",
  },
  description: "Get one item.",
  args: { userId: v.id("users"), itemId: v.id("items") },
  returns: v.union(itemValidator, v.null()),
  handler: ...,
});
```

- `ui` resolves `apps/app/<path>.tsx`, `apps/app/<path>.web.tsx`, or `apps/app/components/<path>.tsx`.
- **Deterministic lint + build validation (`disposabl/valid-mcp-ui`):** Both ESLint (`bun run lint`) and `generate:platforms` (`bun run check` / `bun run deploy`) fail immediately if `ui` is set without MCP enabled, points to a missing/invalid path, references a missing export or non-component file, or imports `convex/react` (directly or transitively) inside the shared view.
- `packages/backend/convex/platformKeys.ts` passes `hosting: components.staticHosting` by default so `resources/read` serves `/_mcp-apps/<slug>.html` with OAuth/API-key scope enforcement.

## 2. Read MCP Tool Data Inside Your Shared Component (`useMcpApp`)

Import `useMcpApp` from `@disposabl/kit/client/mcp` (safe on Web, iOS, Android, macOS, and MCP — returns `null` outside an MCP host, with zero MCP SDK code bundled into your mobile/web app):

```tsx
import { useMcpApp } from '@disposabl/kit/client/mcp'

export function ItemsListView({
  items: itemsProp,
  onSelect,
}: {
  items?: Item[]
  onSelect?: (item: Item) => void
}) {
  const mcp = useMcpApp<Item[]>()
  const items = itemsProp ?? mcp?.data ?? []
  const loading = itemsProp === undefined && Boolean(mcp && !mcp.isConnected)
  const handleSelect =
    onSelect ?? (mcp ? (item) => void mcp.callTool('items_get', { itemId: item._id }) : undefined)

  // Render your normal One HTML + CSS UI once — identical across web, native, and MCP!
  return (...)
}
```

What `@disposabl/kit` handles automatically when building the MCP App:
- **Zero wrapper files needed:** No `apps/app/mcp-apps/*.web.tsx` boilerplate required.
- **Identical styling:** Automatically inlines `apps/app/components/theme.css` (stripping viewport-height `100vh`/`100dvh` declarations so auto-resizing MCP iframes never loop) plus host theme/font synchronization (`useHostStyles`).
- **Automatic `one` / `one/ui` shims:** `One.Linking.open(url)` routes to `app.openLink({ url })`, `One.Haptics` becomes a no-op, and `UI.Input` / `UI.Scroll` map to native HTML elements inside the iframe.
- **Zero `convex/react` inside the shared view:** Keep Convex hooks (`useQuery`/`useMutation`) in the outer `*Screen.tsx` wrapper so the shared `*View.tsx` works with props in the app and `useMcpApp()` in MCP hosts.

## 3. Build and Verify

`bun run build` and `packages/backend` `bun run deploy` automatically run `one export` followed by `build-mcp-apps.ts`, outputting `/_mcp-apps/<slug>.html` into `apps/app/dist/static/`.

Always verify before committing:
```sh
bun run --cwd apps/app format
bun run check
bun run lint
bun run --cwd apps/app format --no-write --check
bun run build
```
