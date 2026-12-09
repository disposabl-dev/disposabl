# Port plan: Exact (`disposabl-dev/disposabl`) → One (`disposabl-one`)

Frontend-only port, screen by screen. Backend is being rebuilt in a
separate chat/branch (`backend/minimal-schema`); this plan touches only
`apps/app/`. Localization is **skipped** (Exact's 448 `t()` keys become
plain English strings). Billing is **included**.

Sources: inventory subagents over both repos (Exact `.contract` files in
`/Users/vivekbezawada/Work/disposabl/apps/apps/`, One `.one/docs/` +
current app). Starting point: commit `2193c0b` on `backend/minimal-schema`
removed the old sandboxer chat frontend; the app is a placeholder
landing screen that passes `one check`/`one test`.

## Routes to create (Exact `routes nav`, `app.contract:100-121`)

| Path | Screen | Slice |
|---|---|---|
| `/` | Landing (web) / Welcome (native signed-out) | S2/S3 |
| `/downloads` | Downloads (QR + store badges) | S2 |
| `/pricing` | Pricing + billing states | S2 + S10 |
| `/changelog`, `/changelog/:date` | Changelog timeline | S2 |
| `/legal/privacy\|terms\|terms-of-use\|privacy-policy` | Legal pages | S2 |
| `/apps` | App library | S5 |
| `/apps/:slug` | App detail + previews | S7 |
| `/apps/:slug/chat` | App chat | S6 |
| `/apps/:slug/data` | Convex data dashboard (web iframe) | S13 |
| `/chat`, `/chat/:threadId` | New/thread chat | S6 |
| `/guides` | Signed-in placeholder header (Exact ships empty) | S1 |
| `/sign-in` | Auth (dialog web / sheet native / desktop handoff) | S3 |
| `/settings` | Settings modal | S11 |
| `/consent` | MCP consent form | S12 |
| `/dashboard/billing` | Billing return → onboarding | S9/S10 |

## Design system (from Exact contracts + landing.css)

Warm paper + ink, no webfont (`system-ui`), `light-dark()` everywhere:

- Paper `#f8f5ef`/`#000`, ink `#101a32`/`#f8f5ef`, muted `#565d6c`/`#a3a8b8`,
  line `#dcd5ca`/`#26262a`, surface `#fefdfb`/`#09090b`, coral `#d94f3b`/`#ff6b57`
- Workspace ground `#f8f7f5`/`#000`, sidebar `#f2f0eb`/`#000`
- Primary CTA (workspace) `#1b2724`→`#dfebe2`; publish green `#15803d`/`#22c55e`;
  danger `#fef2f2`/`#b91c1c` (dark `#2a1111`/`#fca5a5`)
- Android solids `#efedf1`/`#1e2024` (no glass); Apple glass via `UI.Glass`/blur
- Radii: pills 999, cards 12–14, dialogs 20–22 (28 Android); controls 34–46px
- Content widths: chat 52rem, detail 46rem, library 48rem, legal 46rem

## Slices (each ends green: `one check` 0/0 + `one test` + slice smoke test)

- **S0 Design foundation** — `lib/tokens.ts`, brand mark/loader components,
  shared button/field styles, `lib/prefs.ts` (appearance/accent/haptics via
  `One.Storage`, defaults system/cobalt/true), pure-helper tests.
- **S1 Shell + routing** — `components/Shell.tsx` (mobile tab bar / desktop
  sidebar frames, public gate, route loading state), placeholder route files
  for every path above, `(group)` layout if useful. Native upgrades:
  `Stack`/`Tabs` root, `SafeArea.View`, action tab for New Chat.
- **S2 Public web** — landing (hero, platform popovers → `one/ui` `Popover`/
  `Menu`, composer visual, store links), downloads (QR via ported `lib/qr.ts`
  encoder), pricing UI shell (states wired in S10), changelog (search/filter/
  copy-markdown/timeline), legal pages (content ported from `legal-content.ts`).
- **S3 Welcome + auth** — `WelcomeScreen` + `ShowcaseStage` (typewriter via
  `one/values` timeline where cheap, snap reel, haptics), `AuthSheetContent`
  (`one/ui` `Form`/`Field`, `Dialog presentation="adaptive"`), desktop-handoff
  page. Google button present but inert until backend auth lands.
- **S4 Workspace chrome** — `WorkspaceSidebar` (app picker `Menu`, nav links,
  Billing/Connections/Feedback entries, profile card with blurred email),
  `WorkspaceHeader` (breadcrumb/back/panel/share), mobile headers.
- **S5 Apps library** — draft threads, search + platform filter chips
  (`Segmented`/`ToggleGroup`), sort, rows (icon tile + platform icons +
  date), pagination, loading/failed/empty states. Data: hand-built Convex
  refs (`apps/index:list`, `listDraftThreads`) — renders empty states until
  backend functions land.
- **S6 Chat** — `AppChatView`: `VirtualList followEnd` transcript, user
  bubbles (Android tonal vs frosted), media thumbs/chips, meta row with copy
  (`One.Clipboard` + haptics), work divider (`Spinner` + timeline pulse),
  glass composer (`UI.Glass`; solid Android), `One.DocumentPicker` attach,
  `One.Speech` dictation button, jump-to-latest, load-earlier via
  `onStartReached`, billing-error intercept → onboarding (S9).
- **S7 App detail + previews** — hero/actions, releases, preview search/
  filter pills, swipeable rows (`UI.Swipeable` publish/discard — replaces
  Exact scroll-snap), review/install/QR modal (`Dialog adaptive`), media via
  `UI.MediaViewer`, code via `one/code`.
- **S8 Split panel + devices** — right panel (Preview/Devices tabs, viewport
  toggle, iframe on web only via `.web.tsx`), `LiveDeviceStage` (frame
  polling, tap/swipe, menus, type bar). Highest risk; do last among workspace.
- **S9 Onboarding + connections** — full-screen overlay stages
  plans/topup/connections/local/return; checkout opens Stripe URL via
  `One.Linking.open` (https allowlist); connections rows (GitHub/Convex/
  Apple/Google Play) with polling.
- **S10 Billing frontend** — `lib/billing.ts` (status/checkout/portal refs,
  plan catalog, CTA state machine, URL allowlist, error mapping) + pricing/
  onboarding/settings/sidebar/chat-intercept consumers. Degrades to Exact's
  `off`/`test` notices when backend billing is absent.
- **S11 Settings** — modal sheet, account (blurred email reveal), subscription
  row, connections row, appearance/accent/haptics prefs (system `Switch`/
  `RadioGroup`), version copy + toast (`one/ui` `Toast`), sign out,
  delete-account `AlertDialog`.
- **S12 Global overlays** — feedback sheet (`Dialog`), backend-status dialog,
  app updater (`One.Updates` + optional `One.Purchases`-free), MCP consent,
  cross-platform billing dialog, public gate polish.
- **S13 Data tab** — state cards + web-only Convex dashboard iframe bridge
  (`.web.tsx`).

## Billing model (Exact parity unless store policy forces otherwise)

Autumn over Stripe hosted checkout; **no webhooks, no IAP today**.
Local $0 · Lite $5/mo 500cr · Factory $99/mo 10,000cr · Top-up ≥$5
(1¢=1cr, never expires). Gate: credits >10 ready; ≤10 subscribe/topup.
One pending checkout per user; reconcile-on-read.

Frontend (this repo): S10 above. Backend needed (other chat):
`billingCheckouts` table, `autumn-js`, env `AUTUMN_SECRET_KEY`/
`BILLING_STRIPE_READ_KEY`/`PUBLIC_SITE_URL`, `billing:status|checkout|portal`
surfaces (Convex actions or new `convex/http.ts` `/api/billing/web|native`),
usage metering hook. Frontend refs are hand-built (`Symbol.for(...)`) so
they compile before backend lands and degrade to `mode:"off"`.

**Open decision (blocks live native purchases, not UI):** Exact disables
mobile pay (web/Stripe only). One options: (i) parity, (ii) `One.Purchases`
StoreKit IAP (Android docs contradictory — verify on device), (iii) hybrid.
UI is built so the pay button source is one lib call; flipping between
these is a billing-lib/backend change, not a screen rewrite.

## Native upgrades over Exact (adopt in slices above)

`Dialog adaptive`/`AlertDialog` (auth, billing, delete), `Menu`/`ContextMenu`
long-press (message/thread actions), `Swipeable` rows, `VirtualList`
exact-measure + prefetch + pull-refresh, `Form` validation, system
`Switch`/`Slider`/`DateField`, `Toast`, `One.Haptics` everywhere,
`One.Speech` dictation, `One.DocumentPicker`/`ImagePicker`/`UI.Camera` QR,
`One.Clipboard`, `One.Share`, `One.Notifications` (build-ready local),
`MediaViewer`, incremental `one/code` highlighting, `Presence` exits,
keyboard via `useKeyboardValues` + `motion` (keep from removed Shell),
passkeys when backend auth supports it.

## Conventions

`apps/app/AGENTS.md` rules: HTML elements only, camelCase inline
`One.CSSProperties` with `light-dark()`, no React Native imports,
`*.web.*` for browser-only code, safe-area padding, hand-built Convex refs
in `lib/` (never import backend `_generated`), pure helpers in `lib/` so
`one test` can import them (component/`one/ui` imports break the test
bundler — screen assertions via `open('/')`).

## Commit policy in this shared checkout

The backend chat shares this worktree and wiped uncommitted work once
(02:26 checkout/commit collision). Each slice is committed locally
(`apps/app/` only) as soon as it verifies. Nothing pushed without asking.
