# Chat frontend: sandboxer → disposabl-one

Sandboxer (`vivek-yast/sandboxer`, web-only Vite + React) has the clean
chat UI: centered `max-w-3xl` column, right-aligned user bubbles,
plain-text assistant replies with a "Working/Worked for Xs" divider,
muted timestamps, and a rounded composer with Send/Stop. Its backend
already lives here verbatim (`packages/backend/convex/threads/index.ts`
is byte-identical to sandboxer's, moved in 2084523), so this is a
frontend-only port.

## The key realization: One is not React Native

Disposabl-one does not render the chat separately per platform. One
runs the **same React + HTML + CSS** everywhere: to the DOM on web, and
through its native C++ layout/render engine on iOS/macOS/Android/Linux
(no WebView, no JS bridge — see `apps/app/.one/docs/README.md`).
`native.reactNative: false` in `one.config.ts` is exactly that choice.

So sandboxer's web React code is already the right *shape* for One.
The port is not "rewrite for each platform"; it is "swap the web-only
primitives for One's portable ones, once", and `one check` enforces the
portable subset (it rejects e.g. `<a target>`, `window`, unsupported CSS
in shared files). Genuinely platform-specific code goes in
`*.web.tsx` / `*.ios.tsx` files — nothing in the chat needs that split
except, eventually, file picking (below).

## File-by-file map

| sandboxer (web) | disposabl-one | Notes |
| --- | --- | --- |
| `src/App.tsx` (SidebarProvider shell, react-router) | `components/Shell.tsx` + `routes/_layout.tsx` (+ `.web`) | Slim header; `routes/index.tsx` = new chat, `routes/threads/[threadId].tsx` = thread. Web render mode is `spa` (see below). |
| `components/chat-view.tsx` (680 lines) | `components/Chat.tsx` | Same logic: `useUIMessages(stream: true)`, optimistic send, streaming-aware Stop, worked-divider freezing, failed-send retry (text + attachments). The signed-out prompt queue is not ported (below). |
| `ai-elements/conversation.tsx` (`use-stick-to-bottom`) | `one/ui` `VirtualList` with `followEnd` | Built for chat timelines; jump-to-latest button kept via `onScroll` `followingEnd` + `scrollToEnd`. |
| `ai-elements/message.tsx` (`Streamdown` + cjk/code/math/mermaid) | `Markdown` from `one/markdown` + `Chat.css`, via `components/MessageMarkdown.tsx` | Native streaming markdown with built-in code highlighting. Android uses a plain-text fallback (`MessageMarkdown.android.tsx`): One 3.2.3's native support has no Android markdown entry, so importing `one/markdown` breaks Android OTA bundling. Not covered: Mermaid/KaTeX (follow-up: `renderBlock` server-rendered blocks). |
| `ai-elements/prompt-input.tsx` (1463 lines: hidden file input, `FileReader`, drag-drop, paste, screen capture, `URL.createObjectURL`) | `one/ui` `TextArea` + Send/Stop buttons + `One.DocumentPicker` | Enter sends, Shift+Enter newline, composer stays enabled while streaming; messages sent mid-generation queue for a follow-up generation. Drag-drop/paste/screen-capture are web-only DOM features and stay behind. |
| `components/disposabl-loader.tsx` (SVG arc spinner) | `components/WorkDivider.tsx` (`one/ui` `Spinner`) | SVG replaced by the native/web Spinner; divider logic unchanged. |
| `components/ui/sidebar.tsx` + `app-sidebar.tsx` (Radix, `document.cookie`, `matchMedia`) | `components/ThreadSheet.tsx` (`one/ui` `Sheet`) | "Chats" button in the header opens a native bottom sheet (accessible DOM on web) listing threads via `listThreadsRef`, newest first, with New chat and load-more. |
| `components/login-dialog.tsx`, `sign-in-form.tsx` | Existing `AuthScreen` + `AuthGate` in `Shell.tsx` | Sandboxer queues a signed-out prompt behind login; here the auth gate keeps signed-out users on the sign-in screen (auth is enabled — see below). |
| `lib/attachments.ts` | `apps/app/lib/attachments.ts` (verbatim port) | Same allowlist/limits as sandboxer and the backend. Picker: `One.DocumentPicker` with the supported types, multiple picks; results are readable URIs on every platform, materialized with `fetch(uri).blob()` at submit and uploaded via `files.generateUploadUrl` + `registerUpload`, then sent as `files: [{ fileId }]` (backend `sendMessage` resolves them back to AI SDK parts). |
| `index.css` (Tailwind v4 + shadcn oklch tokens) | Inline `One.CSSProperties` with sandboxer's oklch values via `light-dark()` | Tailwind v4 does run on One native (`guides-css.md`), but the house style here is inline styles (see `AuthScreen`), and Radix/lucide/Streamdown would still be web-only with classes kept. Revisit if a future screen wants utility classes wholesale. |
| `convex` client + `@convex-dev/agent/react` hooks | Unchanged | `useUIMessages`/`optimisticallySendMessage` are plain React + Convex queries — no DOM. Frontend refs are hand-built (`lib/chat.ts`) because importing the backend's generated API breaks native bundling. |

## What landed

- `components/Chat.tsx` — the chat screen (message list, work
  dividers, timestamps, file-part rendering for older threads,
  composer with attachments, failed-send retry, load-earlier,
  jump-to-latest).
- `components/ThreadSheet.tsx` — Chats button + `one/ui` Sheet with
  the thread list.
- `components/Shell.tsx` — replaces the `Home` demo screen: Convex
  client + auth gate + slim header (Chats, title, OTA update button,
  signed-in controls) framing every route.
- `lib/chat.ts` — hand-built refs for `threads/index:*` and
  `files:*` (listMessages typed so `stream: true` type-checks against
  the hook).
- `lib/attachments.ts` — sandboxer's validation rules, verbatim.
- Routes: `/` (new chat; first send creates the thread and navigates
  to it) and `/threads/[threadId]`.
- Tests: composer/empty-state presence, attachment validation,
  divider formatting (`tests/chat.one.test.ts`, replacing the
  counter/ping demo tests).

## Web render mode: SPA

`one.config.ts` sets `web.defaultRenderMode: 'spa'`. The chat is fully
client-rendered (Convex over WebSocket, no loader data), so SSG bought
nothing and forced per-route exceptions for dynamic pages. Convex
static hosting falls back to `index.html` for extension-less paths by
default, so deep links (`/threads/:id`) and refreshes work on the
hosted web build with no server. Native targets never used the web
render mode.

## Auth is enabled

As of this change, authentication is on everywhere the app runs:
production and dev deployments have `DISPOSABL_AUTHENTICATION=true`
(plus JWT keys and SITE_URL), the GitHub repo variable
`DISPOSABL_AUTHENTICATION=true` makes every CI build ship the
sign-in flow, and the deploy workflow now mirrors the switch onto
each PR preview deployment (fresh JWT keys per deploy — preview
sessions reset on every push). See `docs/authentication.md`.
Signed-out behaviour is therefore sandboxer's *other* mode by design:
the `AuthGate` keeps signed-out users on the sign-in screen instead
of sandboxer's try-then-login composer with a queued prompt. The
switch still exists (tests run against the no-auth app), it is just
set to true in every real deployment.

## Known gaps / decisions still open

1. **Web-only composer extras** — drag-drop, clipboard paste, and
   screen capture from sandboxer's PromptInput are DOM features; on
   native the picker button is the attach path. Camera capture could
   be added via `One.ImagePicker.launchCamera` (config already allows
   it) if wanted.
2. **Mermaid/KaTeX** in assistant replies — `one/markdown` covers
   CommonMark + fenced-code highlighting; diagrams/math would need
   `renderBlock` server rendering.
3. **Test bundler quirk** — `*.one.test.ts` files are bundled without
   One's app bundler, so importing a component that pulls `one/ui`
   (JSX) from a test fails with "Could not resolve one/ui". Keep test
   imports to `one/test` and pure `lib/` helpers (`lib/formatElapsed.ts`,
   `lib/attachments.ts` exist for this reason); screen assertions go
   through `open('/')`.
4. **Native bundling of dependencies** — `one updates publish` (OTA)
   and native builds follow dist source maps back to TypeScript
   sources, where `./x.js` specifiers don't resolve, and reject Node
   modules. `apps/app/scripts/patch-native-deps.mjs` (the postinstall
   script) strips dist source maps for convex/convex-helpers/
   @convex-dev/agent and stubs the agent client's server-only `ai`
   runtime imports; the client hooks this app uses never call them.
   If OTA publishing breaks after a dependency upgrade, check there
   first.

## Verification

```
cd apps/app && one check          # 0 errors, 0 warnings (all platforms)
cd apps/app && one test           # 4 pass
cd apps/app && one verify         # build + audits pass: / and /threads/sample, light/dark, 390px/1024px, 0 unnamed controls, 0 overflows
cd packages/backend && bun run lint   # typecheck + eslint pass
one updates publish --root apps/app --signing-key <ed25519-key>   # OTA bundle builds (iOS + Android; publisher needs a Mac)
```
