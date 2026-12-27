# One App (`apps/app`)

This app is built with **One** (`one` + React 19 + Tailwind v4 + `apps/app/styles/globals.css`), shipping native iOS, Android, macOS, and Web from one codebase.

## Single source of truth

- Read `../../node_modules/@disposabl/kit/docs/what-to-use-when.md` first, then `design-craft.md`, `native-and-games.md`, and `verify-and-ship.md`.
- Read `.one/docs/README.md` (or use `one mcp`) before using One APIs — One is not React Native or Expo.
- Compose UI from `@disposabl/kit/client/ui` and app-specific `components/ui/*` (`one/ui` + Tailwind v4) styled via `styles/globals.css`, and use route-level `<Tabs>` / `<Stack>` for mobile chrome.
- Run `one check` (every target in `disposabl.json`) and `one verify --fps --json` before opening a PR.
