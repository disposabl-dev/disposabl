# Disposabl Design Standard (v3.0 — Final)

> **Source of Truth:** Synthesizes the real approved design language from `disposabl-exact` (`brand.contract`, `app.contract`, `workspace.contract`, `app-detail.contract`, `split-panel.contract`, `devices-stage.contract`, `disposabl-taste-brand`, `disposabl-product-craft`), upgraded with our icon-first sub/super-badge grammar, WCAG AA+ verified light/pure-black dark tokens, new **Home**, **Chat** (native tab), and **Instagram-Style Guides** screens, and first-class **One 3.9.1** multi-platform & **iPhone Duo** hinge-aware split-screen architecture.

---

## 1. Brand Identity, Polarity & Visual Law

- **Signature Mark:** Exact dual-polarity `DisposablMark` SVG (`#101A32` midnight navy ↔ `#F8F5EF` warm editorial cream lowercase `d` + miniature app window + `#FF6B57` coral play wedge).
- **Branded Loaders (Zero raw `"Loading..."` text):**
  - `DisposablLoader` (`68×68`, inner `30×30` mark, `#FF6B57` spinning 90° coral arc, `1.05s cubic-bezier(0.55, 0.15, 0.45, 0.85)`).
  - `DisposablInlineLoader` (`18×18`, inner `10×10` mark, stroke `6.5`, used in `"Load earlier messages"`, `Working for` dividers, and direct installs).
- **True Dual Polarity:**
  - **Light:** Warm alabaster workspace `#F8F7F5` (editorial cream `#F8F5EF` for public/welcome) + `#FFFFFF` / `#F2F0EB` surfaces + `#101A32` deep navy ink.
  - **Dark:** **Pure OLED Black `#000000`** across every primary ground + `#111113` / `#16181A` / `#1C1C1E` elevated cards + `#F8F5EF` warm cream ink.
- **Platform Material Parity (Apple Liquid Glass vs Android Material 3 Expressive):**
  - **iOS / macOS / Web:** `DsGlass` (`UI.Glass` with `style={{ colorScheme: 'inherit' }}`) on floating bottom pill, expanding chat composer, scroll-to-bottom button, load-earlier pill, and device bar; `border-radius: 22px` modals; soft tinted shadows.
  - **Android:** Material 3 tonal surfaces (`light-dark(#efedf1, #1e2024)` / `light-dark(#e7ebf4, #1e222b)` bubbles), `box-shadow: none`, `border-radius: 28px` dialogs.
- **95/5 Icon-First Learnability Contract:**
  - Universal chrome (`Home`, `Chat`, `Apps`, `Guides`, `Search`, `Back`, `Close`, `Share`, `Send`, `Attach`, `Copy`, `Settings`, `Theme`) stays pure icon + super/sub badges.
  - Domain-novel controls (starter recipes, 3-way iPhone install cards, story rings, `Live | Previews` switch, `Load earlier messages`) pair crisp icons with concise 1-word tags or 3–5 word human phrases (zero walls of text, zero jargon, zero reliance on touch hover).
  - Every icon-only control carries an explicit `aria-label`, desktop `UI.Tooltip`, `≥ 44×44px` touch target, and `2px` `:focus-visible` ring.

---

## 2. Verified Canonical Tokens (`apps/app/components/design/tokens.css`)

```css
:root {
  color-scheme: light dark;
  --app-logo-dark-filter: none;

  /* Legacy @disposabl/kit compatibility */
  --app-background:    light-dark(#f8f7f5, #000000);
  --app-foreground:    light-dark(#101a32, #f8f5ef);
  --app-control:       light-dark(#edeae4, #1e2024);
  --app-font:          system-ui;
  --app-radius:        12px;

  /* Surfaces (Exact alabaster ↔ Pure OLED Black) */
  --ds-bg:             light-dark(#f8f7f5, #000000);
  --ds-bg-editorial:   light-dark(#f8f5ef, #000000);
  --ds-sidebar:        light-dark(#f2f0eb, #000000);
  --ds-surface:        light-dark(#ffffff, #111113);
  --ds-surface-2:      light-dark(#f2f0eb, #171c1a);
  --ds-surface-3:      light-dark(#edeae4, #1c1c1e);
  --ds-surface-m3:     light-dark(#efedf1, #1e2024);
  --ds-selected:       light-dark(#e5e2d9, #222a26);
  --ds-hover:          light-dark(#e7e4dc, #232a27);
  --ds-bubble-user:    light-dark(#ecebe8, #1c1c1e);
  --ds-bubble-m3:      light-dark(#e7ebf4, #1e222b);
  --ds-inverse:        light-dark(#152520, #f8f5ef);
  --ds-inverse-ink:    light-dark(#ffffff, #0c1411);

  /* Glass, Borders & Focus (WCAG 1.4.11 ≥ 3.34:1 controls) */
  --ds-glass-bg:       light-dark(rgba(255, 255, 255, 0.86), rgba(28, 28, 30, 0.85));
  --ds-glass-border:   light-dark(rgba(27, 39, 36, 0.11), rgba(255, 255, 255, 0.14));
  --ds-border:         light-dark(rgba(27, 39, 36, 0.09), rgba(255, 255, 255, 0.11));
  --ds-border-strong:  light-dark(rgba(27, 39, 36, 0.18), rgba(255, 255, 255, 0.22));
  --ds-control-border: light-dark(#7c8491, #6b707d);
  --ds-focus:          light-dark(#1d63b8, #7cc0ff);
  --ds-cutout:         var(--ds-bg);

  /* Ink Hierarchy (WCAG AA+/AAA) */
  --ds-ink:            light-dark(#101a32, #f8f5ef);
  --ds-ink-secondary:  light-dark(#3b4658, #b4bac6);
  --ds-ink-muted:      light-dark(#55606e, #8f96a4);

  /* Brand & Semantic Statuses (All ≥ 4.7:1) */
  --ds-coral:          light-dark(#be2e21, #ff6b57);
  --ds-coral-mark:     #ff6b57;
  --ds-coral-soft:     light-dark(#ffede9, #2e1411);
  --ds-emerald:        light-dark(#146c43, #34d399);
  --ds-emerald-soft:   light-dark(#e3f1e8, #12261c);
  --ds-emerald-ink:    light-dark(#ffffff, #052e16);
  --ds-amber:          light-dark(#9a4d04, #fbbf24);
  --ds-amber-soft:     light-dark(#fef3c7, #451a03);
  --ds-blue:           light-dark(#1d4ed8, #60a5fa);
  --ds-blue-soft:      light-dark(#e8f1ff, #10203a);
  --ds-error:          light-dark(#b91c2e, #ff6b7a);
  --ds-error-soft:     light-dark(#fef2f2, #2a1111);
  --ds-neutral:        light-dark(#525c6a, #94a3b8);
  --ds-neutral-soft:   light-dark(#e2e8f0, #1e293b);

  /* Story Ring Gradient */
  --ds-story-ring:     conic-gradient(from 215deg, #ff6b57 0deg, #ff9248 110deg, #16a34a 220deg, #34d399 295deg, #ff6b57 360deg);
}
```

---

## 3. Icon & Badge Grammar (`PlatformStatusGlyph` + `PreviewStatusIcon` + `IconTile`)

- **Platform Icons (`PlatformIcon.tsx`):** Unified 24×24 SVG set covering all 12 platforms (`web`, `ios`, `android`, `macos`, `windows`, `linux`, `api`, `mcp`, `cli`, `sdk`, `claude-plugin`, `codex-plugin`) plus `google-play`, `testflight`, `qr`, and `DeviceKindIcon` (`ios`, `android`, `duo`).
- **Live Build Ring + Bottom-Right Sub-Badge (`PlatformStatusGlyph`):**
  - Spinning green 90° arc (`#16a34a/#4ade80`) = OTA `updating`; spinning amber arc (`#d97706/#fbbf24`) = Native `building`.
  - Bottom-right `12×12` cutout circle (`1.5px solid var(--ds-cutout)`):
    - Red `!` = Error/Failed
    - Green `⚡` = Instant OTA Live
    - Blue `↓` = Native Binary Ready
    - Emerald `✓` = Web / Connected Live
- **Tab Super-Badges (Top-Right):**
  - `Chat`: Spinning amber `◌` when agent workflow active.
  - `Apps`: Tabular count pill (`apps.length`, hidden at 0).
  - `Guides`: Coral `●` dot while unwatched guides remain.

---

## 4. Navigation, Preserve Continue/Login/Settings & 4 Core Tabs

- **Single-Mount Workspace inside `apps/app/components/Home.tsx`:**
  - Keeps `Welcome` (Continue / Guest Explore), `Login` (`Dialog.Root` / `WebAuthOverlay` / `/device` / `/connect`), `Settings` (`Sheet.Root`), `/changelog`, `/legal/*`, and `/download` 100% intact.
  - `packages/disposabl-kit`: adds minimal backwards-compatible `customChrome` support in `Mobile.tsx`/`Native.tsx` (passing `onOpenSettings` + `onOpenLogin`) and mounts `<SchemeProvider>` in `Web.web.tsx` & `Shell.macos.tsx`.
- **4 Primary Tabs (`Home`, `Chat`, `Apps`, `Guides`):**
  - **Mobile (`< 768px`):** Inline top header (Brand mark + active context + Split/Preview toggle + Settings/Account avatar) + floating `DsGlass` 4-icon bottom pill (`width: min(304px, calc(100% - 24px))`, auto-hides when keyboard opens).
  - **Desktop / macOS (`>= 768px`, non-Duo):** Collapsible left `WorkspaceSidebar` (`68px` compact icon rail ↔ `248px` expanded sidebar with Brand, App Switcher, 4 Nav Tabs, Theme `ModeToggle`, Account/Settings) + minimal `50px` top toolbar with Split toggle & `{actions}`.
  - **Web URL Sync:** Non-destructive `?tab=home|chat|apps|guides&app=<slug>` via `history.replaceState` in `urlSync.web.ts`.

---

## 5. Screen Specifications

1. **Home (Command Deck):**
   - Top compact Story Strip (next 4 unwatched/relevant Guides rings with 1-word tags + `›` to Guides).
   - Hero Quick-Create Capsule (expanding 1-to-4 line input, Attach `+`, Send `↑`) + 4 visual starter recipe chips (`Meals`, `Habits`, `Split`, `Portfolio` — tap prefills capsule cleanly!).
   - Conditional Live Build Pulse Ribbon (Single-Pulse Rule: active app + 4-platform icons + jump to Chat/Split).
   - Your Apps Dock (deterministic 5-color tile / proof thumbnail + Name + platform status dots + `+` tile; collapsed on 0 apps for `<10s Aha!` clarity).
   - Calm Ownership Strip (`GitHub` + `Convex` 1-tap OAuth pills, revealed once signed in or creating).
2. **Chat (Native Tab — Single Big Persistent Chat, 5-by-5 Pagination):**
   - Strictly loads the **latest 5 visible messages** (`limit = 5`), with a centered steady **`Load earlier messages`** pill (`[HistoryIcon / DisposablInlineLoader] + ↑ 5`, clamped dynamically) loading previous 5 without scroll jump.
   - `Working for Xs` / `Worked for Xs` centered hairline dividers with `DisposablInlineLoader` (live 1s ticker while active).
   - Right-aligned user bubbles (attachments ABOVE bubble: 56×56 thumbs / file chips; timestamp + 1-tap copy below; `↱ Queued` pill on steered messages).
   - Full-width borderless assistant markdown (`MessageMarkdown.tsx` + `MessageMarkdown.android.tsx`) + collapsible Build Activity pill + inline App Preview/Ship cards + timestamp & 1-tap copy below.
   - Expanding 1-to-4 line floating `DsGlass` (iOS/macOS/Web) / tonal M3 (Android) composer (`UI.TextArea` + `One.DocumentPicker` + Send `↑` + dedicated Stop `■` on active status bar).
3. **Apps List & App Detail (`apps/:appSlug`):**
   - **Apps List:** Search bar + Sort (`Updated` / `Created`) + horizontally scrollable platform filter chips (`All` + 12 platforms) + `+` New App adaptive dialog + direct-open hairline-divided app rows with deterministic 5-color tiles, platform status icons (up to 5 + `+N`), and relative dates.
   - **App Detail (Standalone, Mobile Sheet, & Duo/Desktop Split Right Pane):**
     - Hero: App icon tile + Name + inline `Chat` / `Open` / `Copy` action row + Ownership pill (`GitHub ↗ · Convex ↗`) + `⋯` overflow menu (Delete confirmation).
     - `Live | Previews` 2-segment icon bar.
     - **Latest Stable Row & Platform Release Deck:** `PlatformStatusGlyph` tiles (`Web`, `iOS`, `Android`, `macOS`) + collapsible `</>` AI & Dev Tools copy-on-tap pills (`MCP`, `API`, `CLI`, `SDK`, `Claude`, `Codex`).
     - **3-Way iPhone Install Modal:** (1) App Store & TestFlight (`Apple $99/yr` — hidden in preview mode), (2) Via Your Mac / Desktop Direct (`Free · 7d`), (3) No Laptop / AppDrop QR (`Free`, scannable pure-SVG QR).
     - **2-Way Android Install Modal:** (1) Google Play Console (`$25 one-time` — hidden in preview mode), (2) Direct Install APK + scannable `136×136` QR + `Install` / `Copy`.
     - **Previews Section:** Human-readable titles, `PreviewStatusIcon` badges (`In review`, `Published`, `Closed`, `Archived`), search & filter pills, visual proofs gallery (`UI.MediaViewer`), Preview Review modal, `Publish` / `Discard` actions, and Preview QR modal (`168×168` pure-SVG QR).
4. **Guides (Instagram-Style Visual Stories & Feed):**
   - Top horizontal `68px` Story Rings tray (`Start`, `Connect`, `iPhone`, `Android`, `Updates`, `Mac`, `AI Tools`, `Split`) with `conic-gradient` unwatched rings and live Emerald `✓` completion sub-badges.
   - Instagram-style swipeable visual carousel cards featuring bespoke animated inline-SVG diagrams (18 portable SVG primitives + CSS `@keyframes`), pagination dots, 1-line slide takeaway, and functional actions (Open Story, Safe Prompt Handoff to Chat / Open Target).
   - Full-screen Interactive Story Player (`Dialog presentation="cover"`): top segmented `one/values` progress bars (`5s`/slide, `useReducedMotion`-aware), left 30% / right 70% tap zones, hold-to-pause, swipe-down & Escape dismiss, visible `≥ 44px` Pause & Close buttons on dark scrim, and floating `DsGlass` bottom CTA pill.
5. **iPhone Duo & Adaptive Split-Screen (`components/duo/`):**
   - Powered by One 3.9.1's `<UI.ReservedRegions.Provider>`, `useHinge()`, `useWindowSegments()`, `useSpanning()`, `useSizeClass()`, and version-guarded `iOS.ArrangementView` (`iOS >= 27.1` + ErrorBoundary fallback).
   - **iPhone Duo Book (`horizontalSegments == 2` or flat unfolded):** Left = Chat (`50%` / `segment[0]`), Center = Zero-Occlusion Hinge Seam (`1px` hairline + `6px` live sync pulse dot), Right = `WorkspaceRightPanel` (`segment[1]`: visual preview/proofs/OG card top 38% + embedded `AppDetail` below), collapsible `100% ↔ 50/50`.
   - **iPhone Duo Laptop/Tent (`verticalSegments == 2`):** Top = `WorkspaceRightPanel` (`50%`), Bottom = Chat & Composer (`flex: 1`).
   - **Desktop / Web / macOS Wide Split (`>= 960px`):** `30%` Chat (`min-width: 300px`) | `70%` `WorkspaceRightPanel` (top 58% Live Web preview with `Desktop ↔ Mobile 390px` frame toggle + Reload + Open + embedded `AppDetail` below), collapsible `100% ↔ 30/70`.
   - **Mobile Single-Screen Fallback (`< 960px` non-spanned):** Tapping Split/Preview opens a swipe-dismissible `UI.Sheet` hosting the Live Preview & App Detail right over Chat — zero dead ends!
