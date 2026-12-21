---
name: verify-proof
description: Build true platform-native UIs (iOS Liquid Glass, Android Material 3, macOS AppKit, Web) with One + `@disposabl/kit/client/ui`, hill-climb on design across real native & web screenshots, and verify every change with assertion-backed Before/After Proof v2 bundles posted cleanly to the PR and Preview.
---

# Verify, Hill-Climb & Ship Native-Grade Apps with Proof v2

Use this workflow for every feature, bug fix, UI update, or performance change — both in Disposabl itself and in generated apps/games. Agents MUST visually inspect real native & web screenshots and verify state assertions rather than guessing from code alone.

## 1. Ship True Platform-Native UI First (Never Fake Web-Div Apps on Mobile)

- **Native Navigation Chrome (Mandatory on Mobile):**
  - Multi-tab apps MUST use One's `<Tabs>` (`routes/(tabs)/_layout.tsx`) with SF Symbols on iOS (`tabBarIcon: { type: 'sfSymbol', name: '...' }`) for a real iOS 26/27 Liquid Glass `UITabBarController` and Material 3 bottom bar on Android.
  - Screen headers & modal flows MUST use `<Stack>` + `<Stack.Header>` (`<Stack.Header.Title large>`) + `<Stack.Toolbar>` + `presentation: 'formSheet'` (or `Dialog presentation="adaptive"` / `Sheet`), with `<NativeHome customChrome ... />`.
  - **NEVER** hand-roll HTML `<nav>` bottom tab bars or HTML `<header>` chrome on iOS/Android.
- **Cross-Platform Native Controls (`@disposabl/kit/client/ui` + `one/ui`):**
  - Compose first from `@disposabl/kit/client/ui` (`Button`, `Segmented`, `FilterChips`, `ActionMenu`, `Select`, `Tabs`, `GlassCard`, `Card`, `GroupedList`, `Screen`, `HScroll`, `Dialog`, `Sheet`, `AlertDialog`, `SwitchRow`, `Field`, `Input`, `TextArea`, `SearchField`, `ListRow`, `Section`, `Badge`, `Avatar`, `Metric`, `Banner`, `EmptyState`, `Skeleton`, `Disclosure`).
- **Anti-Slop Visual Restraint (P0):**
  - **NEVER** sandwich every headline or card between an ALL-CAPS eyebrow above and a grey coaching/tutorial paragraph below.
  - **NEVER** ship the default Disposabl starter icon (`apps/app/public/app-icon.png`), placeholder two-letter app monograms, or `dev.disposabl.starter` package IDs — every app needs its own real spaced display name, unique reverse-DNS `packageName`, and bespoke SVG/PNG logo uploaded to Disposabl.
  - Prefer clean native lists, hairline separators, generous breathing room, crisp icons, and tabular numerals over boxed card clutter and bullet-joined metadata dumps.
  - Follow `one check` portability rules (`light-dark()` tokens, zero `backdrop-filter` / `-webkit-*` / `appearance` / HTML `title=`).

## 2. Fast Agent Design Hill-Climbing Loop (`--sheet` + Real Native Simulators)

```sh
# Fast agent design hill-climb probe (contact sheet + DOM design audit across dark/light & mobile/desktop)
bun scripts/verify-proof.ts --sheet --routes "/" --viewports mobile,desktop
```

Add `--base origin/main` (or `--before-url https://...`) to generate a side-by-side Before vs. After contact sheet (`.verify/sheet-diff.png`).

1. Open `.verify/sheet.png` (and `.verify/sheet-diff.png`) + `.verify/hillclimb.json` with `read_file`.
2. For native mobile/desktop changes, verify on Local Peach Canvas (10 devices) or real iOS Simulator / Android Emulator / macOS build.
3. Fix every P0/P1 finding and re-run `--sheet` until clean in both light and dark modes.

## 3. Cover the Change with Real Tests (Red-on-Base for Bug Fixes)
- **UI / user flows**: Add or update a `*.one.test.ts` test under `apps/app/tests/` covering the changed interaction.
- **Logic / state machines / bug fixes**: Add a `*.test.ts` unit or property test. For bug fixes (`fix:` / `Fixes #<n>`), CI's `--red-on-base` gate verifies your new test fails on `origin/main` before passing on `HEAD`.

## 4. Generate Assertion-Backed Before / After Proof v2

```sh
bun scripts/verify-proof.ts --base origin/main \
  --routes "/<changed-route>" \
  --steps '[
    {"action":"click","text":"Save"},
    {"action":"assertVisible","text":"Saved"},
    {"action":"reload"},
    {"action":"assertVisible","text":"Saved"}
  ]' \
  --summary "Short human-readable summary of what changed"
```

Supported `ScriptStep` actions:
- **Interactions:** `goto`, `click`, `type`, `scroll`, `theme`, `wait`, `snap`, `reload`
- **Assertions (fail non-zero on `after`):** `assertVisible`, `assertText`, `assertAbsent`, `assertUrl`, `assertNetwork`
- **Replay flows:** Pass `--save-flow .verify/flows/<name>.json` to commit reusable zero-LLM deterministic flows.
- **Zero-build remote comparisons:** Pass `--preview-url <afterUrl> --before-url <prodUrl> --skip-checks` to diff two live deployments directly with zero local dev server.

What Proof v2 emits into `.verify/`:
- `.verify/proof.mp4` — GitHub-ready H.264 MP4 (`<= 9.5 MB`), side-by-side Before vs. After with gliding cursor, click rings, and dead-air trimming.
- `.verify/poster.png` + `.verify/video-sheet.png` — 6-frame motion summary for 1-glance inspection.
- `.verify/proof.json` — SHA-bound `disposabl.proof.v2` manifest with deterministic `ProofContract`, SHA-256 locked claims (`held | broken | needs_human | unverified`), `stepTrace` with action-effect checks, `networkErrors`, `serverErrors`, anti-tampering scan, artifact SHA-256 digests, and calibrated `confidence` score + merge tier (`auto_merge | auto_fix | human_review`).

## 5. Inspect Visually & Attach to Preview / PR (Zero-Duplication Layer 1 → Layer 2)

Open `.verify/video-sheet.png`, `.verify/poster.png`, `.verify/proof.json`, and key PNGs via `read_file`. Once verified:

```sh
bun scripts/verify-proof.ts --base origin/main \
  --routes "/<changed-route>" \
  --steps steps.json \
  --preview-url "<previewUrl>" \
  --pr <prNumber> \
  --summary "What changed and what was verified" \
  --attach-preview "<appId>:<previewSlug>" \
  --post-pr
```

CI's `pr-proof` Layer-2 gate automatically detects the SHA-matched `proof.json` manifest embedded in the PR comment and passes in ~15s without re-recording a generic fallback video.
