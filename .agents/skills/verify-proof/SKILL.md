---
name: verify-proof
description: Build true platform-native UIs (iOS Liquid Glass, Android Material 3, macOS AppKit, Web) with One + `@disposabl/kit/client/ui`, hill-climb on design across real native & web screenshots, and verify every change with Before/After Preview Proofs posted cleanly to the PR and Preview.
---

# Verify, Hill-Climb & Ship Native-Grade Apps with Preview Proofs

Use this workflow for every feature, bug fix, UI update, or performance change — both in Disposabl itself and in generated apps/games. Agents MUST visually inspect real native & web screenshots rather than guessing from code alone.

## 1. Ship True Platform-Native UI First (Never Fake Web-Div Apps on Mobile)

- **Native Navigation Chrome (Mandatory on Mobile):**
  - Multi-tab apps MUST use One's `<Tabs>` (`routes/(tabs)/_layout.tsx`) with SF Symbols on iOS (`tabBarIcon: { type: 'sfSymbol', name: '...' }`) for a real iOS 26/27 Liquid Glass `UITabBarController` and Material 3 bottom bar on Android.
  - Screen headers & modal flows MUST use `<Stack>` + `<Stack.Header>` (`<Stack.Header.Title large>`) + `<Stack.Toolbar>` + `presentation: 'formSheet'` (or `Dialog presentation="adaptive"` / `Sheet`), with `<NativeHome customChrome ... />`.
  - **NEVER** hand-roll HTML `<nav>` bottom tab bars or HTML `<header>` chrome on iOS/Android.
- **Cross-Platform Native Controls (`@disposabl/kit/client/ui` + `one/ui`):**
  - `@disposabl/kit/client/ui` resolves `.ios.tsx` / `.android.tsx` / `.macos.tsx` / `.tsx` automatically:
    - `Button` -> `iOS.Button` (`glassProminent`/`glass`), Material 3 `Android.Button`, AppKit `macOS.Button`, Web `UI.Button`.
    - `Segmented` -> SwiftUI `iOS.Picker` (`segmented`), Material 3 `Android.SingleChoiceSegmentedButtonRow`, AppKit `macOS.SegmentedControl`, Web segmented bar.
    - `GlassCard` -> `UI.Glass` (SwiftUI Liquid Glass on iOS, `NSGlassEffectView` on macOS, Material 3 `surfaceContainer` on Android, frosted blur on Web).
    - `Screen`, `HScroll`, `Dialog`, `Sheet`, `SwitchRow`, `Input`, `TextArea`, `ListRow`, `Section`, `Badge`, `EmptyState`.
  - Use platform files (`*.ios.tsx` with `one/ios`, `*.android.tsx` with `one/android`, `*.macos.tsx` with `one/macos`) for platform-distinct surfaces (SwiftUI `iOS.Form` / `iOS.GlassEffectContainer`, Material 3 `Android.Card` / `Android.FilterChip` / `Android.ExtendedFloatingActionButton`, macOS `_desktop.ts` / `_commands.ts`).
- **Anti-Slop Visual Restraint (P0):**
  - **NEVER** sandwich every headline or card between an ALL-CAPS eyebrow above and a grey coaching/tutorial paragraph below.
  - Prefer clean native lists, hairline separators, generous breathing room, crisp icons, and tabular numerals over boxed card clutter and bullet-joined metadata dumps.
  - Follow `one check` portability rules (`light-dark()` tokens, zero `backdrop-filter` / `-webkit-*` / `appearance` / HTML `title=`).

## 2. Fast Agent Design Hill-Climbing Loop (`--sheet` + Real Native Simulators)

Run the contact-sheet probe for web/responsive checks AND verify native screens on iOS Simulator / Android Emulator (or Peach Canvas):

```sh
# Fast agent design hill-climb probe (contact sheet + DOM design audit across dark/light & mobile/desktop)
bun scripts/verify-proof.ts --sheet --routes "/" --viewports mobile,desktop
```

Add `--base origin/main` to generate a side-by-side Before vs. After contact sheet (`.verify/sheet-diff.png`).

**Hill-climb loop:**
1. Open `.verify/sheet.png` (and `.verify/sheet-diff.png` if `--base` was passed) + `.verify/hillclimb.json` with `read_file`.
2. For native mobile/desktop changes, build and inspect real screenshots on iOS Simulator (`one build --target ios-simulator`) and Android Emulator (`one build --target android`) or Peach Canvas — web Chromium cannot render `one/ios` Liquid Glass, `UITabBarController`, or Jetpack Compose.
3. Fix every P0/P1 finding (clutter, eyebrow/subtitle bloat, clipping, overflow, non-native chrome, contrast) and re-verify until clean in both light and dark modes.

## 3. Cover the change with a real test
- **UI / user flows**: Add or update a `*.one.test.ts` test under `apps/app/tests/` covering the changed interaction.
- **Core math, state machines, or game logic**: Add a `*.test.ts` unit or `fast-check` property test to cover edge cases.

## 4. Generate the Before / After Video Proof
Run one command from the repository root:

```sh
bun scripts/verify-proof.ts --base origin/main --summary "Short human-readable summary of what changed"
```

What it captures automatically into `.verify/`:
- **Inline PR video** (`.verify/proof.mp4`): GitHub-ready H.264 MP4 (`<= 9.5 MB`), composed as a labeled **Before vs. After side-by-side video** when `--base` is set, with gliding cursor, click rings, and automatic dead-air trimming.
- **Agent video review sheets**: `.verify/poster.png` + `.verify/video-sheet.png` (6 evenly-spaced frames from `proof.mp4`).
- `one check --format json`, `one verify --fps --json`, `bun test`, DOM design audit score, and Before/After PNG screenshots.

## 5. Visually inspect Before vs. After before shipping
Open `.verify/video-sheet.png`, `.verify/poster.png`, and key native/web PNGs with `read_file`:
- Does iOS use real native tabs, headers, Liquid Glass, and SwiftUI controls? Does Android use real Material 3 controls?
- Is typography calm, clean, and free of eyebrow/subtitle slop?
- Did any existing screen, theme, or metric regress compared to `Before`?

## 6. Attach to Preview & PR comment (with native inline GitHub video!)
Once clean, publish the exact same video + screenshots + checks to the Preview and/or PR:

```sh
bun scripts/verify-proof.ts --base origin/main \
  --summary "What changed and what was verified" \
  --attach-preview "<appId>:<previewSlug>" \
  --post-pr
```
