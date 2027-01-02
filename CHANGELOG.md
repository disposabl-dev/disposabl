# Changelog

## 2027-01-02

### Mobile Settings on Canvas, smoother macOS Canvas previews, and live Local Peach fixes
Platforms: Web, iOS, Android, Mac, CLI

Disposabl Canvas now previews the native Settings screen across iPhone, iPhone Duo, Android, and macOS, keeps the macOS app's embedded Canvas toolbar clear when switching platforms, and fixes live Local Peach simulator launches.

- Adds the native Settings screen (`/?settings=1`) to iPhone, iPhone Duo, Android, and macOS Canvas captures in both signed-out and signed-in views without duplicating Web Settings.
- Guards embedded WebView mounts inside Peach's hosted simulator so foldable iPhone Duo open and laptop workspaces never crash with a missing WebView host adapter error.
- Prevents the macOS app's embedded Canvas from leaving the "Loading Canvas" badge stuck over Comments and Refresh after platform tab switches while keeping real navigation errors recoverable.
- Syncs `@disposabl/kit@^1.43.1` to fix live Local Peach iframes stalling on self-signed fetch proxies, prevent modal badge truncation, and support platform-scoped `canvas.routes`.

### Faster Canvas sandbox connect, cleaner mobile simulator captures, and resilient Duo previews
Platforms: Web, iOS, Android, Mac, CLI

Connecting cloud mobile simulators from Disposabl Canvas now starts and attaches faster, cold-boot simulator screenshots wait for full display paint without noisy browser ResizeObserver warnings, and foldable Duo laptop previews degrade cleanly when embedded web views are unavailable.

- Eliminates redundant sandbox bootstrap, credit, and preview roundtrips during Canvas Connect and returns direct attach credentials for already-running sandboxes.
- Auto-upgrades older cloud sandboxes for signed-in mobile sessions and frameless captures, verifies inner simulator canvas paint before capturing first frames, and filters benign ResizeObserver warnings.
- Wraps native live and Canvas web previews in a resilient fallback boundary so foldable Duo laptop views never crash when an embedded WebView host adapter is unavailable.

### Instant background CLI updates, local Canvas sign-in, and cloud mobile simulators
Platforms: Web, iOS, Android, Mac, CLI

Disposabl command-line tools now check for and stage updates quietly in the background so commands run with zero startup delay, and local Canvas sessions include built-in Disposabl sign-in, frameless cloud mobile simulators, a locked topbar, and persistent stacked or grouped multi-state views.

- Runs CLI update checks and staging in a background process and activates new releases on the next run, removing extra update flags from onboarding and workflow commands.
- Adds one-click Disposabl sign-in directly inside local Canvas so signed-out users can authenticate the CLI and unlock cloud mobile simulators without leaving the browser.
- Routes local mobile simulators to Disposabl's cloud sandbox by default with cache-first loading, frameless edge-to-edge captures, signed-in mobile screen previews during local development, a fixed two-tier topbar, and persistent Stack and Group state views.

### PostHog analytics connections, auto-provisioning, telemetry, and AI usage tracking
Platforms: Web, Mac, iOS, Android, CLI, API, MCP

Connect PostHog with one-click OAuth and enable full-stack PostHog analytics on new or already-live apps, with automatic project creation and Convex Pro log/error stream setup during app creation, automatic disable when PostHog plan limits are reached, privacy-safe replay masking, and built-in opt-out controls everywhere.

- Added one-click PostHog OAuth (US & EU Cloud) in Account Connections, inline inside the New App Analytics toggle, and in Chat so new users can connect PostHog seamlessly and auto-provision during app creation.
- Automatically disables analytics cleanly if PostHog rejects project creation due to the Free (1 project) or Pay-as-you-go (6 projects) limit, while keeping billing upgrade and existing project picker controls available in App Settings.
- Added `disposabl analytics` commands for checking status, connecting PostHog, enabling or disabling analytics, listing projects, and syncing Convex streams, plus `disposabl telemetry` controls and `DO_NOT_TRACK` support.
- Added privacy-safe PostHog analytics, crash diagnostics, feature flags, chat/attachment replay masking, and automatic PostHog LLM Analytics AI usage reporting across Disposabl web, Mac, mobile, CLI, and backend.

### Smoother workspace resizing and mobile previews
Platforms: Web, iOS, Android, Mac

The workspace now updates when the layout changes as you resize a window. Plans and credits share a scrollable mobile view, and Canvas groups consecutive simulator actions to reduce waits between steps.

### iOS Smart App Banner on Disposabl and generated apps
Platforms: Web, iOS

Opening Disposabl or any App Store-linked generated app in Safari on iPhone or iPad now shows Apple's native Smart App Banner so visitors can launch or install the iOS app in one tap.

- Added the iOS Smart App Banner across Disposabl's public web pages so mobile Safari visitors can jump straight to the iOS app.
- Automatically syncs each linked app's Apple App Store ID when connecting App Store Connect so generated web apps include the Smart App Banner by default with zero manual configuration.

### One-click CLI login approval and sign-in status check
Platforms: Web, CLI

Signing in from the terminal now uses a one-click browser approval link with no manual code typing, and the CLI adds a direct sign-in status check alongside faster multi-platform Canvas previews.

- Approving a terminal or desktop sign-in link in your browser now confirms the session in one click and preserves your request smoothly across Google and Apple sign-in redirects.
- Adds a CLI sign-in status check and split start-and-wait login flow so coding agents and scripts can verify authentication or hand off approval links cleanly.
- Speeds up local Canvas previews with direct browser capture, parallel initial loading, and automatic macOS and mobile signed-in preview support.

### Faster sign-in to Studio, instant checkout balance sync, and guided account setup
Platforms: Web, iOS, Android, Mac

Signing in now takes you straight into Studio, returning from checkout refreshes your credit balance automatically, and chat shows interactive connection prompts when GitHub or Convex still need to be linked.

- Automatically opens Studio right after signing in or creating an account, while keeping direct account management visits on your account page with an Open Studio button and expanding plans when arriving from pricing.
- Automatically refreshes your credit balance with short retries when returning from web checkout and cleans up the return parameter from the address bar.
- Displays the interactive GitHub and Convex connection card directly in chat when either account is not connected yet.

### Mobile web chat and responsive layout polish
Platforms: Web

Using Chat, Settings, and live previews on mobile browsers is now smooth and reliable from the first prompt through checkout and account setup.

- Keeps the mobile chat header clean and legible without clipping actions, and adds one-tap access to Settings and Connections right from the top bar.
- Tracks mobile browser soft keyboards cleanly, prevents unintended input zoom on phones, and keeps composer controls steady when tapping send or attachments.
- Shows inline GitHub and Convex connection prompts directly in Chat, opens web checkout in the same tab so mobile browsers do not block it, and preserves your typed landing prompt through sign-in.
- Fixes overlapping filter controls inside the mobile preview sheet, keeps demo sample apps intact when switching tabs, and simplifies landing copy.

### Free local development tier on pricing and billing screens
Platforms: Web, Mac, iOS, Android

Building locally with your own coding agent is now featured as a free tier right alongside cloud credit plans on the pricing page and inside the in-app billing modal.

- Added a Free local development tier on the pricing page with a one-click prompt copy button and a direct link to the setup guide.
- Added a Free local development card to the in-app plans and billing screens so signed-in and signed-out users can copy the starter prompt or open the setup guide on any device.
- Preserved billing intent when choosing a paid plan from the pricing page and kept web sign-in in the same tab.
- Refined the credit usage breakdown card so narrow phone screens display usage bars, percentages, and activity rows cleanly without clipping.

## 2027-01-01

### Smoother Studio refresh and multi-platform Canvas previews
Platforms: Web, Mac, iOS, Android

Refreshing a signed-in Studio page now transitions smoothly without flashing the public landing screen, and Disposabl Canvas renders clean Studio views across web, Mac, iPhone, and Android.

- Holds a clean loading state while restoring an existing session on web and Mac instead of briefly showing the signed-out landing or welcome screen.
- Lets Disposabl Canvas inspect Mac and mobile Studio tabs and sample apps cleanly in development without missing-billing errors when test billing keys are unset.

### One-line start page for coding agents
Platforms: Web, CLI

Start building a new app from any coding agent by pasting one shareable link, with automatic Markdown delivery for agents and an interactive prompt builder for people.

- Added a start page where you can copy the starter prompt in one click, optionally append your app idea live, or open the raw Markdown instructions directly.
- Automatically serves clean Markdown to coding agents and curl while showing the interactive guide to browsers.
- Added a compact copy strip below the home page prompt box so developers can jump straight into Claude Code, Codex, Cursor, Antigravity, or Gemini CLI.

### Store delivery secrets wait until an app is linked
Platforms: iOS, Android, CLI

Brand-new apps no longer receive TestFlight or Google Play delivery secrets before they are linked to a store app, keeping initial builds fast and quiet, and linking an app automatically configures all required GitHub Actions secrets.

- Delays syncing Apple TestFlight and Google Play GitHub Actions secrets until the app is linked to App Store Connect or Google Play Console while preserving Android signing keystores and macOS notarization.
- Automatically pushes the relevant GitHub Actions store secrets when you connect an app to Apple App Store Connect or Google Play.

### Non-blocking store preflight and guided TestFlight / Google Play setup
Platforms: iOS, Android, CLI

Native builds now stay green when your Apple or Google developer account is connected but a new app has not been created in the stores yet, alongside a guided setup command and updated publishing documentation.

- Preflights App Store Connect and Google Play readiness before attempting delivery so missing first-time store setup marks delivery as setup required instead of failing your native build.
- Adds a guided publish setup command in the CLI that prints the exact app name, bundle or package identifier, suggested SKU, store console links, and checklist, with an option to open the creation pages in your browser.
- Updates the publishing guide with clear one-time setup steps for Apple App Store Connect and Google Play Console.

### macOS Canvas screenshots and desktop app polish
Platforms: Mac, Web, iOS, Android

Disposabl Canvas now captures native Mac app screenshots on Apple Silicon Macs with full comment pinning, alongside desktop layout and build reliability fixes for the Mac app.

- Captures light and dark native Mac app windows directly inside Disposabl Canvas on Apple Silicon Macs while skipping automatically on unsupported hosts.
- Fixes Mac desktop app packaging, menu command startup, and title bar spacing across the welcome screen, workspace views, and chat composer.

## 2026-12-31

### Faster live Canvas previews and cleaner AI errors
Platforms: Web, iOS, Android, Mac

Live Canvas previews stream directly for smoother updates, reload automatically when switching between apps, and show clearer messages when the AI service hits a temporary issue.

### More reliable app creation and Canvas previews
Platforms: Web, iOS, Android, Mac

Chat can now create a private app at the start of a build and report its progress. Cloud Canvas previews reliably reach the running board, navigate all native mobile screens, and use a compact single-row header on mobile web.

## 2026-12-30

### Native App Store and Google Play publishing with live store previews
Platforms: Web, iOS, Android, Mac

Prepare, validate, submit, and track App Store and Google Play releases directly inside Disposabl using your existing store connections, with dedicated read-only store listing previews for every app.

- Added App Store and Google Play preview pages per app showing staged metadata, screenshots, release notes, and submissions — with a clear submission guide for unsubmitted apps and hoverable pending-update indicators on live listings.
- Added pre-submit dry-run validation, rate-limit guardrails, Apple real-time status webhooks, and Google Play inbound email tracking so review stages and reviewer comments stay logged in one timeline.
- Added Disposabl CLI, API, and MCP publishing commands so developers and coding agents can stage launch-ready store listings automatically from the start.

### Automatic Canvas preview in chat, custom-domain live previews, and mobile quick preview
Platforms: Web, iOS, Android, Mac

Disposabl Chat now automatically opens your infinite Canvas workspace alongside chat whenever a cloud sandbox is running, and opens your app's live site when the sandbox is off.

- Opens a 30% chat and 70% Canvas preview split automatically on desktop and tablets whenever a sandbox is running, with a resizable divider and a sidebar you can keep open or collapsed.
- Shows your app's live production site — preferring your connected custom domain when verified — whenever you open Preview while the sandbox is off, and lets you switch cleanly between Canvas and Live while running.
- Displays Canvas automatically on the right pane of iPhone Duo, and adds a compact floating Open Preview pill above chat on phones whenever a sandbox is running.
- Retires the legacy 10-device cloud browser view in favor of the infinite Canvas workspace.

### Smoother Disposabl Canvas navigation, live interactive commenting, and automatic dev sign-in
Platforms: Web, iOS, Android, Mac

Disposabl Canvas now lets you and coding agents focus on changed screens, test live interactive states, pin comments without closing open menus or dialogs, and switch into signed-in previews automatically.

- Arranges screens in a clean horizontal row collapsed to viewport height by default, with per-screen and board-wide expand and collapse controls and smooth cursor-anchored zoom and pan.
- Lets you double-click any screen to interact live and switch straight to commenting without dismissing open dropdowns or dialogs, tagging each comment with its interactive state, while accurately inheriting your app's custom stylesheet colors.
- Automatically creates and reuses a local development user when switching to Signed in—with no manual sign-in popup—and preserves your Canvas session smoothly across dev server restarts.
- Adds scoped screen capture, live view control, automated screen interaction checks, and worktree comment commands directly in the Disposabl CLI.

### Local multi-platform Canvas studio with live comments and cloud mobile previews
Platforms: Web, iOS, Android, Mac

Starting your app locally now opens your live website alongside Disposabl Canvas, styled with your app's own colors and theme so you can inspect every screen across desktop, mobile web, iPhone, iPhone Duo, and Android in one place.

- Automatically launches both your live app and Disposabl Canvas when starting local development, with Web and Mobile Web frames ready immediately and live updates as you edit.
- Adds full pinned comments across screens for both people and AI assistants, with create, edit, resolve, reopen, delete, and one-click fix prompt copy.
- Automatically connects to an already-running cloud mobile sandbox when switching to iPhone, iPhone Duo, or Android, prompts cleanly to connect or top up when stopped or out of credits, and adds local Canvas commands to the Disposabl CLI.

### Native Android formatting, palette-matched tabs, and keyboard accuracy
Platforms: Android, iOS, Mac, Web

Chat messages on Android now render natively with smoother scrolling, navigation tabs match the app's color palette, and search and setup fields keep exact text without unwanted auto-capitalization.

- Switched Android chat messages to native formatted text rendering with pre-warmed message scrolling for faster threads.
- Matched the active Android tab indicator to the app's theme instead of the system wallpaper, and kept domain search, app search, and pairing fields exact as typed.
- Improved native delete confirmation prompts, voice dictation error messages, and macOS desktop layout stability.

## 2026-12-28

### Automated link previews, search discovery, and transparent light and dark icons
Platforms: Web, iOS, Android, Mac

Sharing any page on Disposabl — including What’s new, pricing, downloads, showcase, legal pages, and docs — now shows an accurate page title, summary, and freshly generated preview card instead of the homepage icon.

- Added automated social preview cards for every public route, with live latest release highlights on the changelog preview.
- Added search and AI discovery files including crawl rules, a sitemap, structured page data, an RSS feed for changelog updates, and AI-readable documentation indexes.
- Replaced the white-backed app icon with transparent light and dark marks across web favicons, link preview cards, and native dark-mode app icons.

## 2026-12-27

### Credit breakdown for AI inference and cloud sandboxes
Platforms: Web, iOS, Android, Mac

See how recent credits are split between AI inference and cloud sandbox compute right inside your billing panel, along with an expandable activity list showing individual calls, token counts, and sandbox charges.

- Added a recent usage split bar and summary comparing AI inference credits against cloud sandbox compute credits in Plans and Account billing.
- Added an expandable activity list showing recent AI turns, web searches, image generations, and cloud sandbox billing slots with exact credit amounts and timestamps.

### Live credit updates, whole-number balances, and continuous build progress
Platforms: Web, iOS, Android, Mac

Credits now update live while your app is building without refreshing the page, always display as whole numbers, and longer builds keep their step count and elapsed timer continuous from start to finish.

- Synced live credit deductions to the sidebar, plans sheet, and settings as AI and sandbox work runs, rounded cleanly to whole numbers.
- Automatically paused cloud sandboxes right after agent runs or Canvas sessions end (with a 10-minute idle auto-stop safety net instead of 60 minutes) so idle compute no longer burns credits.
- Fixed longer multi-stage builds so step counts and elapsed timers stay continuous instead of resetting mid-build, and fixed long builds stopping prematurely after repeated time-slice handoffs.
- Enforced credit checks when extending active cloud Canvas sessions so compute pauses automatically once credits reach zero.

### Managed push delivery for connected apps
Platforms: iOS, Android, API

Connected apps can send alerts with images and links through Disposabl. The service verifies each request, reports provider errors and reuses receipts for repeated requests.

### Native iOS and Android controls polish
Platforms: Web, iOS, Android, Mac

Switches, sliders, segmented tabs, date and time pickers, loading spinners, progress indicators, toggles, and confirmation alerts now render cleanly with native platform styling on iOS and Android.

- Fixed clipped switches, ghost borders, and oversized tracks on iOS and Android so switches, sliders, segmented tabs, selects, and toggles follow each platform's native look without layout overflow.
- Fixed native confirmation alerts on iOS, added a clean bottom-sheet date and time picker with range limits on Android, improved spinner contrast on primary buttons and dark surfaces, and added smooth indeterminate progress motion.

### Push notifications setup, Google Cloud OAuth, Apple Push, and automatic provisioning
Platforms: Web, iOS, Android, Mac, CLI, MCP, API

Enable push notifications per app with automatic platform checks, account-level connections, and guided setup.

- Connect Google Cloud once for Android push and save your Apple Push key securely for iOS push.
- Enable notifications from App Settings or the CLI: web-only apps turn on immediately, mobile apps report every missing requirement at once with direct Google Cloud connection links and secure Apple Push setup, and connected accounts automatically provision Android and Apple push identifiers with checkpointed retry handling.

### Built-in charts, smooth expanding sections, and upgraded design docs
Platforms: Web, iOS, Android, Mac

Added portable bar, line, donut, and activity heatmap charts, smoother height reveal transitions on expanding panels, subtle status text transitions, and updated agent design guides.

- Added interactive bar, line, donut, and activity heatmap charts with keyboard and touch inspection that adapt cleanly to light mode, dark mode, and right-to-left layouts.
- Upgraded accordion and collapsible sections with smooth height transitions and synced the latest variant-first and right-to-left design rules into the agent guides.

### Larger mobile touch targets for sign-in and modal controls
Platforms: Web, iOS, Android, Mac

Password and email reveal controls and mobile modal close buttons now meet comfortable touch target sizes, and verification code prompts use a cleaner borderless appearance.

- Enlarged password visibility, email reveal, and web modal close button hit areas on mobile screens while keeping desktop proportions compact.
- Removed the extra nested border around agent connection verification codes and aligned code typography with the desktop sign-in dialog.

### Multi-device simulator selection fix and tactile button feedback
Platforms: Web, iOS, Android, Mac

Fixed selecting specific combinations of simulator devices in Disposabl Canvas, added gentle tactile press feedback across buttons, fixed spacing around rolling number labels, and updated the agent documentation.

- Selecting comma-separated device lists in Disposabl Canvas now targets every named iPhone, iPad, Android, and foldable simulator reliably.
- Buttons now respond with hit-test-safe tactile press feedback while honoring reduced-motion preferences, and rolling counters preserve spaces around prefix and suffix units.

### Streamlined app workspace
Platforms: Web, iOS, Android, Mac

Simplified app navigation so each app stays focused on Details and Secrets & Settings.

- Removed unused store-publishing screens and menu shortcuts from app views and account settings.

### Shorter top-level commands for apps, previews, domains, and connections
Platforms: CLI, MCP, API

Promoted core app, preview, deployment, domain, connection, agent, and canvas operations to canonical top-level endpoints and CLI commands.

- Use direct top-level commands (`disposabl apps`, `disposabl previews`, `disposabl domains`, `disposabl connections`) and matching API/MCP tool names without versioned prefixes.

## 2026-12-26

### Built-in image generation, automatic preview archival, and CLI account checks
Platforms: Web, iOS, Android, Mac, CLI, API

Added native Zero Data Retention image generation for the Disposabl agent, automatic preview cleanup on PR close and branch deletion, and API-key support for `disposabl whoami`.

- **Zero Data Retention image generation:** The Disposabl agent can now generate and edit PNG, JPEG, and WebP app icons, illustrations, and transparent assets directly inside your project workspace with strict Zero Data Retention.
- **Automatic preview archival on PR close and branch delete:** Closing a pull request or deleting a branch now immediately archives and pauses its preview deployment alongside the existing 14-day idle archive window.
- **Reliable `disposabl whoami` with API keys:** Running `disposabl whoami` now works cleanly with both signed-in CLI sessions and personal API keys.

### Store publishing, simplified app settings, and easier icon uploads
Platforms: Web, iOS, Android, Mac, CLI, MCP, API

Streamlined app management so store publishing, sign-in settings, secrets, and interactive app lists work consistently across every app.

- **Store publishing on every app:** Manage App Store and Google Play listings, screenshots, and release rollouts directly from your app workspace and CLI.
- **Cleaner sign-in and secret settings:** Configure Apple and Google sign-in defaults or app-specific credentials and encrypted secrets from a single unified settings flow.
- **Upload any app icon format:** Set or update an app's icon with PNG, JPEG, WebP, or SVG images in a single step, and browse your apps interactively inside MCP clients.
- **Reliable mobile update status:** Over-the-air mobile updates now keep their latest status and install links even when native builds are skipped in the same release.

### Custom domains with Cloudflare search and automatic DNS setup
Platforms: Web, iOS, Android, Mac, CLI, MCP, API

Search available domains with live at-cost Cloudflare pricing, connect your Cloudflare account for one-step DNS setup and domain purchasing, or copy DNS records for any registrar.

- Search domain availability instantly without needing to connect a registrar account, with direct Cloudflare purchase links.
- Connect Cloudflare to automatically configure required DNS records, verify your custom domain, and keep your app URL updated once verified.
- Link any existing domain idempotently to view its live verification status and required DNS records, with unverified domains safe to remove and verified domains locked against accidental deletion.

### App visibility, private invites, and public Showcase
Platforms: Web, iOS, Android, Mac, CLI, MCP, API

Control who can view or collaborate on every app with Private, Unlisted, and Public visibility, permanent `/apps/:appId` links, email-based sharing, and a new web Showcase.

- Set any app to **Private** (owner & invited emails only), **Unlisted** (anyone with the permanent link), or **Public** (featured on `/showcase`).
- Invite collaborators by email as **Read only** (app overview & production downloads with zero GitHub/Convex details) or **Write** (adds previews, preview resume, and deployments).
- Logged-out invitees see a minimal app invite screen with an **Accept Invite** flow that returns straight to the app after sign-up or sign-in; signed-in invitees see shared apps automatically in their Apps list with a **Read only** or **Collaborator** badge.

### Simplified payments, CLI billing links, and payments guide
Platforms: Web, iOS, Android, Mac, CLI

Streamlined payments across Web, iOS, Android, and the CLI while adding the Payments & Paywalls guide to Disposabl Docs.

- Simplified billing storage and payment verification so mobile in-app purchases run with less backend overhead and cleaner store price loading.
- Added billing portal links alongside balance checks (now listing available plans and credit packs) and checkout links in the Disposabl CLI.
- Published the Payments & Paywalls guide in Docs covering Apple App Store, Google Play, Stripe web/CLI checkout, and paywall best practices.

### New design craft, workflow, and code review documentation
Platforms: Web, CLI

Added new guides in Disposabl Docs covering visual design craft, isolated-branch delivery workflows with live previews, and lightweight code review practices.

- Browse the full set of guides from the Docs home page, including direct links to Getting Started, Design Craft, Workflow, and Code Review.

### Faster preview deployments and release builds
Platforms: CLI

Web preview deployments, mobile update releases, and automated verification checks now complete faster across pull requests and main branch builds.

- Increased static asset upload parallelism and batched deployment staging and cleanup calls.
- Skipped redundant runner startups, duplicate checks, and stale dependency caches across build and CLI publishing workflows.

### Refreshed sign-in, welcome, mobile settings, and billing screens
Platforms: Web, iOS, Android, Mac

Modernized email sign-in, password reset, agent connection consent, welcome previews, mobile settings, feedback, and billing panels with Disposabl's unified light and dark design across every platform.

### Polished native-feeling controls and refreshed public pages
Platforms: Web, iOS, Android, Mac

Upgraded modals, segmented controls, pickers, switches, and publishing forms across the app while refreshing Docs, Blog, API Reference, Legal, and Changelog pages with unified styling.

### Unified visual theme foundation across every device
Platforms: Web, iOS, Android, Mac

Consolidated Disposabl's light and dark color tokens into a single shared theme foundation so surfaces, typography, and controls stay consistent across web, desktop, and mobile.

## 2026-12-25

### Unified `disposabl canvas` command for cloud simulators
Platforms: CLI

Replaced separate device and canvas commands with a single `disposabl canvas` workflow that shares your cloud workspace lifecycle and billing and forwards simulator commands directly.

- Run `disposabl canvas start`, `status` (read-only), and `stop` to manage your 10-device cloud canvas without starting a stopped workspace.
- Stream local dev servers with `disposabl canvas load`, capture screenshots or recordings locally, and pass simulator verbs directly (for example `disposabl canvas describe` or `disposabl canvas and-pixel-10 do tap-text "Continue"`).

### Browse the agent guides
Platforms: Web

Open Docs to search the same guides your agent uses to build and publish apps.

### Faster chat replies, screenshot inspection, and complete account deletion
Platforms: Web, iOS, Android, Mac

Chat now runs on our unified builder engine with smoother streaming, live visual inspection of app screenshots, and complete one-tap account deletion.

- Replies start faster without spinning up a workspace until your request actually needs one.
- Your assistant can now visually inspect app icons and screenshots directly while building and verifying your app.
- Deleting your account now immediately signs out every session and removes all conversations, files, apps, and cloud workspaces.

## 2026-12-24

### Clean start for new users and reliable Android sign-in
Platforms: Android, iOS, Mac, Web

New workspaces now start cleanly without sample chat conversations or placeholder apps, and signed-in mobile sessions stay connected when sending messages.

- Removed dummy chat history, sample apps, and fake queued sign-in replies from the workspace fallback state.
- Kept signed-in sessions on the live workspace during reconnects and token refreshes, and replaced silent fallback to offline data with a clear retry screen if loading fails.
- Preserved your message draft if sending fails and opened sign-in directly when you are signed out.

## 2026-12-23

### Real-time credit balance checks and accurate AI & sandbox metering
Platforms: Web, iOS, Android, Mac

Credit balances and usage deductions are now powered directly by Autumn as the single source of truth, with unified metering across both AI and sandbox compute.

- Removed the separate cached balance table in favor of live Autumn balance checks (accounting for unbilled sandbox minutes) before every AI model call, stopping both the active reply and sandbox immediately when credits run out.
- Switched billing integration to `autumn-js` and routed both AI usage (via `@convex-dev/ai-budget`) and sandbox compute (1 credit/minute, flushed cleanly on stop or every 10 minutes with adaptive low-balance checks) into one metered ledger with clear labels (`ai` vs `sandbox`) and automatic retries on transient errors.

### Cleaner, more accurate App Store & Google Play release tracking
Platforms: Web, iOS, Android, Mac

Publishing release history now stays clean and up to date as your apps move through review and go live.

- Fixed real-time App Store status updates so they always update the active release instead of reviving an older superseded placeholder.
- Fixed retried Google Play submissions for the same build so they stay consolidated into one release card with full history, and cleared stale submission notes once a release is live.

## 2026-12-22

### Cleaner app switcher sidebar, full-screen Secrets & Settings, and polished Publishing
Platforms: iOS, Android, Mac, Web

Navigating between your apps, chat prompts, settings, and store releases is now faster and cleaner across desktop, Mac, and mobile.

- Added an app selector dropdown and an always-visible New prompt button at the top of the desktop and Mac sidebar, with dedicated Details, Secrets & Settings, and Publishing sections for the active app.
- Moved app Secrets & Settings onto its own full-screen view with Secrets, Sign-In, and General tabs, and unified mobile and iPhone Duo app headers into one bar with a quick section switcher and Chat button.
- Fixed dropdown pickers, action menus, and dialog overlays staying visible when closed on web browsers, and simplified Publishing store status banners into one clear message per store.

### Smoother Google Play updates when manual review submission is required
Platforms: Android, Web, iOS, Mac, CLI

When Google Play requires you to click Send for review manually in Play Console—such as after a policy rejection or with Managed Publishing enabled—Disposabl now saves your listing edits, images, and releases automatically and clearly tells you the one remaining step.

- Listing changes, screenshots, and release promotions are saved instead of failing, with a direct link to Play Console Publishing overview to submit for review.
- Any remaining Google Play error now surfaces the exact message clearly across the app and command line instead of a generic server error.

### Full-screen Publishing workspace with release pipelines
Platforms: iOS, Android, Mac, Web

App Store and Google Play management now lives on one calm, full-screen Publishing page per app with clear progress steps and fewer cluttered tabs.

- Opening Publishing from app details shows only the platforms your app supports — side by side on wider screens and stacked cleanly on mobile — with a step-by-step release progress tracker for each store.
- Automatically selects the latest testing build with a compact dropdown for older versions, and merges Release, Listing, Media, and Activity onto one screen with concise store feedback summaries.

### Clearer options to delete specific data without closing your account
Platforms: iOS, Android, Mac, Web

You can now see how to remove individual apps, chats, or uploaded files—or request deletion of specific data—without deleting your whole account.

- Added clear guidance for removing some or all account data while keeping your account open, processed within 30 days.
- Standardized support links across the website footer and store listings.
- Updated sample preview chat messages to match the current SnowGlobe 3D and Neon Drift showcase.

### Clearer Google Play permission guidance when publishing
Platforms: Android, Web, iOS, Mac, CLI

If a Google Play service account is missing permissions to save store listings, screenshots, or releases, Disposabl now shows the exact service account email, missing checkboxes, direct Play Console link, and step-by-step fix instructions.

### Built-in privacy, terms, account deletion, and support pages
Platforms: iOS, Android, Mac, Web, CLI

All common privacy, terms, account deletion, and support web links now work out of the box across Disposabl and every newly created app so store submissions never trip over missing pages.

- Added dedicated Delete Account & Data and Support pages alongside Privacy Policy and Terms of Use, reachable from all common short links.
- Added a store URL health check in the command-line publishing tool to verify every required link responds before submitting for review.

### Read full App Store and Google Play review emails
Platforms: iOS, Android, Mac, Web, CLI

Read complete store review feedback and policy messages directly inside Disposabl without details getting cut off.

- Tap any store email in the Publish sheet (or check publishing logs from the command line) to read the full message and fetch older shortened emails on demand.
- Refresh statuses across both stores in one step without selecting a release ID first.

### Manage App Store and Google Play listings and media in every app
Platforms: iOS, Android, Mac, Web, CLI

You can now inspect and edit your full App Store and Google Play listings, upload screenshots (including iPhone Duo) and App Preview videos, remove outdated assets, and manage releases directly inside Disposabl — without logging into App Store Connect or Play Console.

- Added `Listing` and `Media` tabs inside the Publish sheet across web, iPhone, Android, and Mac with live character counters, locale selection, reviewer details, Play tracks, promo video URLs, and thumbnail previews.
- Added `disposabl publish delete-media`, Google Play `defaultLanguage` and per-track release notes editing, sequential multi-store build listing, and cleaner Apple webhook sync when submissions fire immediately.

### New 3D showcase and trending 2027 holiday starter apps
Platforms: iOS, Android, Mac, Web

Replaced the sample Pocket Chef showcase across the landing page, welcome carousel, and starter prompts with **SnowGlobe 3D** (Astra 6.3), **Neon Drift** (Opus 5.6), and **Scout**, plus trending 2027 Christmas and 3D starter templates.

- Replaced the demo app showcase, chat examples, and welcome artwork with a custom studio-lit 3D Christmas snow globe (`SnowGlobe 3D`) alongside `Neon Drift` and `Scout`.
- Updated starter prompts to feature trending 2027 and holiday concepts including 3D snow globes, Tokyo drift racing, Secret Santa wishlists, RunClub 3D terrain routes, longevity tracking, and voice AI agents.

### Full App Store and Google Play publishing from the command line
Platforms: iOS, Android, CLI

You can now update store listings, upload screenshots (including iPhone Duo), upload App Preview videos, list testing builds, and submit apps for review straight from the CLI.

- Added `disposabl publish` commands for managing store titles, subtitles, keywords, descriptions, release notes, links, and reviewer notes across Apple App Store and Google Play.
- Added direct screenshot and App Preview video uploads with automatic formatting checks and iPhone Duo support, alongside refreshed Disposabl store screenshots featuring apps, 3D games, and AI agents.

### Every new app now ships with its own custom app icon
Platforms: iOS, Android, Mac, Web

Newly generated apps now verify and apply their own custom app icon across every platform instead of accidentally falling back to the Disposabl logo.

- The app builder workflow now rasterizes, uploads, visually checks, and verifies every new app's icon before review and publishing.
- Changing an app's vector icon or icon background color now triggers fresh native app builds automatically.

## 2026-12-21

### Email sign-in and password reset across every platform
Platforms: iOS, Android, Mac, Web, CLI

Sign in and create accounts with your email address and password, with built-in email verification and password reset links sent through Resend.

- Replaced username sign-in with verified email and password across web, iPhone, Android, Mac, and the CLI (`disposabl login --email`).
- Added Forgot password and Reset password flows with 10-minute reset links, automatic session sign-out on other devices, and seamless mobile deep-link handoff.

### Account Connections, App Settings, and one-click Apple & Google sign-in setup
Platforms: iOS, Android, Mac, Web, CLI

Configure Sign in with Apple and Sign in with Google once at the account level, then turn them on for any app with automatic environment syncing.

- Added a dedicated Settings page on web and Mac, plus a new Connections & sign-in section in mobile Settings to save reusable Apple and Google sign-in defaults once.
- Added an App Settings sheet on every app to toggle Apple or Google sign-in, copy ready-to-paste callback URLs, verify live status, and manage encrypted app secrets.
- Added streamlined CLI sign-in commands that read Apple key files and Google OAuth JSON directly and sync changes to your apps immediately.

### Store-ready subscriptions, mobile store policy compliance, and fresh store previews
Platforms: iOS, Android, Mac, Web

Subscriptions on TestFlight and App Store Review now verify reliably, and mobile builds strictly link only to official TestFlight and Google Play releases.

- Fixed in-app subscription verification for TestFlight, App Store Review, and Google Play license testers, including subscriptions and renewals without an existing account token.
- Mobile apps on iPhone and Android now only open official TestFlight, App Store, or Google Play links (or guide you to Store Publishing) and never show direct binary downloads or browser sideload handoffs, while Mac and Web retain full download options.
- Updated App Store, Google Play, Mac, and iPhone Duo store screenshots and listing metadata to match the redesigned studio.

### Fix mobile crash when signing in
Platforms: iOS, Android

Signing in from the welcome screen now transitions smoothly into your workspace without crashing.

- Dismisses the sign-in sheet cleanly before loading your workspace so signing in with Apple, Google, or a password stays rock solid.
- Opens straight into your workspace when you are already signed in instead of briefly flashing the welcome screen.

### Custom app logos, package names, and real installer filenames
Platforms: iOS, Android, Mac, Web

New apps now ship with their own logo, unique package name, and clearly named installer files instead of generic placeholders.

- Downloaded Android, iPhone, and Mac installers now use your app's real display name including spaces so installed builds are easy to tell apart.
- Apps now display their uploaded logo or a clean geometric icon instead of plain two-letter initials.

### Reliable Android modal close buttons and simulator compatibility
Platforms: iOS, Android

Fixed tapping the close button inside Android sheets and hardened startup reads on simulator hosts.

- Tapping the close icon in Settings, Plans, and modal sheets on Android now dismisses immediately.
- Guarded startup app metadata, storage, and update checks when running inside simulator hosts so mobile previews open reliably.

### Simpler platform picker, live Mac previews, and cleaner design across every device
Platforms: iOS, Android, Mac, Web

Disposabl feels calmer, sharper, and easier to navigate across the website, mobile apps, and Mac app.

- Choose target platforms or filter your apps from a compact icon button that opens a clean dropdown instead of long rows of chips.
- Preview live deployed apps right inside the Mac app with Desktop and Phone frame toggles, reload, Light and Dark appearance controls, resizable split panes, and a full native macOS menu bar.
- Try the interactive website showcase across Web and iPhone frames that stay in sync live as you tap, navigate easily on phones with a new mobile menu, and enjoy cleaner typography, dialogs, and coded welcome previews on iPhone, Android, and Mac.

### Faster app updates, stronger preview proofs, and automatic issue grouping
Platforms: iOS, Android, Mac, Web

Updates now ship much faster across every platform, and app previews show clearer verification confidence at a glance.

- Backend-only and web-only edits skip unnecessary mobile and Mac rebuilds, while mobile over-the-air updates publish immediately in parallel instead of waiting behind full app builds.
- Previews now surface a clear verification score and design check badge alongside Before and After proofs.
- Repeated bug reports and runtime errors from generated apps automatically group into a single GitHub issue instead of creating duplicates.

### Cleaner built-in app design and expanded native controls
Platforms: iOS, Android, Mac, Web

Apps built with Disposabl now draw from a richer library of native controls and calmer visual defaults from the first screen.

- Added native dropdown menus, filter chips, pickers, grouped lists, search fields, tabs, banners, and confirmation dialogs across iPhone, Android, Mac, and web.
- Guided the builder to match each screen's design to its purpose, keeping everyday tools calm and native while giving landing pages clear visual focus.

## 2026-12-20

### Native iOS Liquid Glass, Android Material 3, and macOS apps by default
Platforms: iOS, Android, Mac, Web

Apps built with Disposabl now ship true platform-native navigation, controls, and cleaner visual hierarchy on every device.

- Shared controls now render SwiftUI Liquid Glass on iOS, Material 3 Jetpack Compose on Android, and AppKit controls on macOS automatically.
- Generated apps default to native tab bars, navigation headers, and calm scannable typography without cluttered banners or web-styled chrome.

### Interactive API reference, built-in docs, and blog publishing
Platforms: Web, API

Browse and test every endpoint directly in your browser, and publish fast documentation and blog articles just by writing Markdown.

- Explore endpoints, schemas, and copy-ready code examples in a visual API reference that matches your app's light and dark design.
- Drop Markdown pages into your documentation or blog folders to publish fast, searchable, AI-ready guides, articles, and feeds automatically.
- Keep unused documentation and blog addresses cleanly hidden until you add your first page.

### Search, buy, and connect custom domains for your apps
Platforms: Web, Mac, iOS, Android, CLI, MCP, API

Give any Disposabl app its own custom web address without leaving your workspace.

- Search available domains with live annual registration and renewal prices, then reserve and connect a domain with a direct checkout link.
- Connect a domain you already own for free with clear setup records and live status checks, or sync natively when your hosting plan supports custom domains.
- Refresh verification status anytime from the Domains panel, command line, or connected coding assistants.

### Smoother themes, clearer layouts, and richer Android chat

Switching themes, browsing your apps, and reading replies now feel smoother across every screen.

- Switching between Light and Dark mode on the web now updates every workspace screen, account dialog, and changelog page immediately.
- App detail headers on phones give your app name full room above action buttons, while desktop split previews align cleanly to the top edge.
- Android chat replies now display headings, lists, quotes, code blocks, and links cleanly, and iPhone Duo controls stay clear of the edge tabs.

### Native previews, Liquid Glass, Material You, and Mac shortcuts

Disposabl feels at home on iPhone, Android, and Mac.

- Preview your live apps and watch verification videos right inside the iPhone and Android apps.
- Float Chat controls in Liquid Glass on iPhone and Mac, and match your Android wallpaper with Material You surfaces, hardware Back navigation, and foldable split layouts.
- Find apps faster on Mac with Command-K, open Settings with Command-Comma, and send feedback directly from your Mac account panel.

### Clearer app details, simpler install choices, and refreshed guides

Every screen in Disposabl now leads with one clear next action and cleaner visual hierarchy.

- Redesigned Guides with crisp light-and-dark illustrations in a cleaner, single-grid layout and a full-screen walkthrough view.
- Simplified App details with a single primary action, cleaner Apps list filters, and clear, jargon-free choices for installing on iPhone and Android (plus system Share support).
- Added confirmation alerts before deleting an app or canceling an App Store review, unified starter ideas across New app and Chat, and spelled out credits clearly across every plan card.

### Calmer navigation, simpler chat, and private account controls

Building in Disposabl feels noticeably quieter and easier to scan on both phones and desktops.

- Simplified the top bar, desktop sidebar, and split preview menu so your conversation and live preview stay front and center, with larger tap targets across Chat.
- Kept one Stop button while building, added tap-to-zoom image previews, clipboard image paste, and long-press reply actions on iOS and Android.
- Blurred your email in Account and Settings with a one-tap reveal toggle, and added a clear confirmation dialog before deleting an account.

### Editorial website redesign and restored brand palette
Platforms: Web, Mac, iOS, Android

Disposabl now feels calmer, sharper, and unmistakably cohesive across both warm light mode and pure black dark mode.

- Refreshed the home page with a live interactive desktop and iPhone preview right beneath the prompt composer.
- Simplified pricing, downloads, and What’s new pages with clearer hierarchy, higher text contrast, and fewer competing buttons.
- Removed technical clutter from preview status labels, billing cards, and feedback confirmations.

### Annotate live previews and switch themes or screen sizes
Platforms: Web, Mac

Point directly at anything in your live app preview to guide design improvements faster.

- Turn on Annotate in the preview toolbar to click an element or circle a region, add a quick note, and send it straight into chat.
- Switch between Light, Dark, and System appearance right in the preview bar to inspect both modes side by side.
- Cycle between Desktop, Phone, and Tablet preview widths with a single click.

### Landing page, clickable app platform icons, and simpler app distribution
Platforms: Web, Mac, iOS, Android

Getting started and sharing your apps is now clearer and faster across every screen.

- New website landing page with an interactive prompt box, App Store, Google Play, and Mac download links, and one-click navigation straight into the Studio workspace.
- Unified layout across the landing page, downloads, pricing, changelog, and legal pages, with a cleaner What’s new view and Developer platform filter toggle.
- Every app row now shows clickable icons for all of its platforms so you can open or install builds directly from the list.
- Clearer iOS and Android install dialogs on web, mobile web, and Mac show all distribution options side by side — TestFlight ($99/year, Recommended), Disposabl for Mac, AppDrop, Google Play ($25 one-time), and direct IPA or APK downloads with QR codes.
- Native mobile apps open the full distribution sheet directly in your browser.

### Publish straight to the App Store and Google Play
Platforms: iOS, Android, Mac, Web

Take builds from TestFlight and Google Play testing all the way to live store releases right from your app details page.

- Submit a TestFlight or Google Play testing build to production with a single tap, with automatic release after approval or staged rollouts.
- Track review progress at a glance with a live summary right in app details and a full status log for each release.
- Go live manually, pause or expand rollouts, cancel pending reviews, and send store review feedback straight into chat to fix issues fast.
- Connect optional Google Play email notifications to automatically capture release updates and policy feedback.

## 2026-12-19

### Redesigned Studio, unified releases, and Mac device install
Platforms: iOS, Android, Mac, Web

A calmer, cleaner Studio makes building apps, games, and agents effortless on every screen — from iPhone and Android to Mac and foldable iPhone Duo.

- Unfold iPhone Duo to build on the left while inspecting live previews and releases side by side on the right.
- Native bottom tabs on mobile and an expandable sidebar on Mac and web keep your apps and credits one tap away.
- Production and preview branches live together in one unified Releases list, with one-tap status details whenever a build is running or needs attention.
- On Mac, sign and install your iOS and Android builds straight to nearby phones over Wi-Fi or USB.
- Guided step-by-step setup helps new creators connect GitHub, Convex, and credits in seconds.

### Simple credit plans and one-time top-ups
Platforms: iOS, Android, Mac, Web

Choose the plan that fits your projects and keep your balance synced across every device.

- Starter includes 750 monthly credits for $5 a month, and Pro includes 10,000 monthly credits for $49 a month.
- Grab a one-time 500-credit pack for $5 whenever you need extra credits, with no subscription required.
- Subscribe or top up directly with Apple In-App Purchase, Google Play, or web checkout.

### Holiday app starters and account controls
Platforms: iOS, Android, Mac, Web

Jump straight into seasonal apps and manage your workspace with confidence.

- Start a Secret Santa exchange, family Christmas trivia night, or holiday dinner planner in a single tap.
- Report any AI reply directly from chat and permanently delete your account anytime from Settings.

### Faster loading and smoother everyday performance
Platforms: Web, iOS, Android, Mac

Pages load faster, repeat visits feel instant, and typing and streaming in chat stay smooth across desktop and mobile.

- Faster cold starts and repeat loads on web, iPhone, Android, and Mac.
- Smoother typing, scrolling, and live updates in chat and guides.
- Quicker response times across the command-line tool and connected assistants.

## 2026-12-18

### Interactive apps view inside AI assistants
Platforms: MCP

When you ask a connected AI assistant to list or inspect your Disposabl apps, it can now display an interactive view right inside the conversation.

- Search, filter by platform, and click any app to inspect live production deployments and download links.
- Automatically falls back to plain text in assistants that do not display interactive views.

### Smoother GitHub and Convex account connections

Connecting your accounts as a new user now works cleanly even if you already installed Disposabl on GitHub before.

- Pick directly from your existing GitHub personal account or organizations, or install on a new one in a single step.
- Fixed an issue that prevented Convex team sign-in from completing for new accounts.

## 2026-12-17

### Speak your prompts with voice dictation
Platforms: iOS, Android, Mac, Web

Tap the microphone in chat to speak instead of typing, then review and send your message right away across iPhone, Android, Mac, and web.

### Cleaner What’s new page
Platforms: Web

Simplified the updates page with plain-language highlights and a Developer toggle next to search for API updates and full history.

## 2026-12-15

### Redesigned workspace, guides, and app management
Platforms: Web, iOS, Android, Mac

A calmer workspace makes it easier to jump between Home, Chat, Apps, and Guides — including split-screen support on foldable phones.

- Delete apps you no longer need cleanly in one step.
- Share your published apps on clean, memorable links.
- Faster mobile app updates that arrive without waiting for a full reinstall.

## 2026-12-14

### Easier Mac installs and smoother app setup
Platforms: Web, Mac

- Drag and drop Disposabl straight into your Applications folder with the new Mac installer.
- Verify your connected accounts before creating a new app so setup works cleanly on the first try.

### In-app feedback with attachments
Platforms: Web, iOS, Android, Mac

Send bug reports and ideas right from inside the app, with up to 5 screenshots or files attached.

### Built-in What’s new page
Platforms: Web

Every app now includes a clean product updates page right out of the box.

## 2026-12-13

### Shared accounts and file uploads everywhere
Platforms: Web, iOS, Android, Mac

Sign in seamlessly and upload files across web, iPhone, Android, and Mac with automatic cleanup when items are removed.
