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
| `src/App.tsx` (SidebarProvider shell, react-router) | `components/Shell.tsx` + `routes/_layout.tsx` (+ `.web`) | Slim header instead of sidebar; `routes/index.tsx` = new chat, `routes/threads/[threadId]+spa.tsx` = thread. `+spa` because web's default render mode is SSG. |
| `components/chat-view.tsx` (680 lines) | `components/Chat.tsx` | Same logic: `useUIMessages(stream: true)`, optimistic send, steering-aware Stop, worked-divider freezing, failed-send retry. Attachments and the signed-out prompt queue dropped in this slice (below). |
| `ai-elements/conversation.tsx` (`use-stick-to-bottom`) | `one/ui` `VirtualList` with `followEnd` | Built for chat timelines; jump-to-latest button kept via `onScroll` `followingEnd` + `scrollToEnd`. |
| `ai-elements/message.tsx` (`Streamdown` + cjk/code/math/mermaid) | `Markdown` from `one/markdown` + `Chat.css` | Native streaming markdown with built-in code highlighting. Not covered: Mermaid/KaTeX (follow-up: `renderBlock` server-rendered blocks). |
| `ai-elements/prompt-input.tsx` (1463 lines: hidden file input, `FileReader`, drag-drop, paste, screen capture, `URL.createObjectURL`) | `one/ui` `TextArea` + Send/Stop buttons | Enter sends, Shift+Enter newline, composer stays enabled while streaming (steering). |
| `components/disposabl-loader.tsx` (SVG arc spinner) | `components/WorkDivider.tsx` (`one/ui` `Spinner`) | SVG replaced by the native/web Spinner; divider logic unchanged. |
| `components/ui/sidebar.tsx` + `app-sidebar.tsx` (Radix, `document.cookie`, `matchMedia`) | **Deferred** | Correct One shape is a `one/ui` `Sheet` (bottom sheet on phones, card on wide screens) listing threads via `listThreadsRef` in `lib/chat.ts`. |
| `components/login-dialog.tsx`, `sign-in-form.tsx` | Existing `AuthScreen` + `AuthGate` in `Shell.tsx` | Sandboxer queues a signed-out prompt behind login; here the optional-auth gate already keeps signed-out users on the sign-in screen. |
| `lib/attachments.ts` | **Deferred** | Validation rules port as-is; picking/upload needs a spike on One's `ImagePicker`/`DocumentPicker` result shapes and native `fetch` upload of blobs (`files.generateUploadUrl` + `registerUpload` already exist backend-side). DOM paste/drag-drop stay web-only (`*.web.tsx`). |
| `index.css` (Tailwind v4 + shadcn oklch tokens) | Inline `One.CSSProperties` with sandboxer's oklch values via `light-dark()` | Tailwind v4 does run on One native (`guides-css.md`), but the house style here is inline styles (see `AuthScreen`), and Radix/lucide/Streamdown would still be web-only with classes kept. Revisit if a future screen wants utility classes wholesale. |
| `convex` client + `@convex-dev/agent/react` hooks | Unchanged | `useUIMessages`/`optimisticallySendMessage` are plain React + Convex queries — no DOM. Frontend refs are hand-built (`lib/chat.ts`) because importing the backend's generated API breaks native bundling. |

## What landed

- `components/Chat.tsx` — the chat screen (message list, work
  dividers, timestamps, file-part rendering for older threads,
  composer, failed-send retry, load-earlier, jump-to-latest).
- `components/Shell.tsx` — replaces the `Home` demo screen: Convex
  client + optional-auth gate + slim header (title, OTA update button,
  signed-in controls) framing every route.
- `lib/chat.ts` — hand-built refs for `threads/index:*` (listMessages
  typed so `stream: true` type-checks against the hook).
- Routes: `/` (new chat; first send creates the thread and navigates
  to it) and `/threads/[threadId]` (deep-linkable, SPA on web).
- Tests: composer/empty-state presence + divider formatting
  (`tests/chat.one.test.ts`, replacing the counter/ping demo tests).

## Known gaps / decisions still open

1. **Attachments** — picker + upload spike described above; until
   then the composer is text-only (receiving/displaying file parts in
   history already works).
2. **Thread sidebar** — `Sheet` + `listThreads` (`lib/chat.ts` already
   carries the refs); also gives thread titles via `getThread`.
3. **Signed-out behaviour** — with auth *enabled*, `AuthGate` blocks
   signed-out users entirely (unlike sandboxer's try-then-login
   composer). With auth *disabled* (the current default), the backend
   thread functions require an identity, so sending fails into the
   retry banner. Chat therefore needs `DISPOSABL_AUTHENTICATION=true`
   on the deployment (see `docs/authentication.md`) to be usable.
4. **Mermaid/KaTeX** in assistant replies — `one/markdown` covers
   CommonMark + fenced-code highlighting; diagrams/math would need
   `renderBlock` server rendering.
5. **Test bundler quirk** — `*.one.test.ts` files are bundled without
   One's app bundler, so importing a component that pulls `one/ui`
   (JSX) from a test fails with "Could not resolve one/ui". Keep test
   imports to `one/test` and pure `lib/` helpers (`lib/formatElapsed.ts`
   exists for this reason); screen assertions go through `open('/')`.

## Verification

```
cd apps/app
one check   # 0 errors, 0 warnings (all platforms)
one test    # 3 pass
one verify  # build + audits pass: / and /threads/sample, light/dark, 390px/1024px, 0 unnamed controls, 0 overflows
```
