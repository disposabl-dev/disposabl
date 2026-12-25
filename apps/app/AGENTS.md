# One app (Platform-Native Disposabl App)

This app is built with **One 3.15+**: one React project that ships **true platform-native apps** on iOS (UIKit + SwiftUI Liquid Glass), Android (Material 3 + Jetpack Compose), macOS (AppKit + `NSGlassEffectView`), and the Web.

## Read the docs & skills in this project

- One's local documentation lives in `.one/docs/` (start with `.one/docs/README.md`, `.one/docs/native-components.md`, `.one/docs/guides-ios-ui-liquid-glass.md`, `.one/docs/guides-android-native.md`, `.one/docs/guides-desktop-native.md`, `.one/docs/components-Tabs.md`, `.one/docs/components-Stack.md`). `.mcp.json` also wires `one mcp` (`one_docs_search`, `one_check`, `one_verify`, `one_capture`).
- Read `.agents/skills/design-craft/SKILL.md` (and `references/ui-kit.md`) before designing or editing any UI screen.
- One 3 is not React Native or Expo — look an API up in `.one/docs/` before using it.

## Ship True Native Chrome & Controls First (NEVER Hand-Roll HTML Mobile Chrome)

1. **Bottom tabs -> `<Tabs>` (`routes/(tabs)/_layout.tsx`)**:
   - Use One's `<Tabs>` + `<Tabs.Screen>` (`import { Tabs } from 'one'`). On iOS 26/27 this renders a real `UITabBarController` Liquid Glass floating tab bar; on Android it renders Material 3 bottom navigation.
   - Pass SF Symbols on iOS via `tabBarIcon: { type: 'sfSymbol', name: 'house' }`, and vector icon components on Android/Web.
   - Use `<NativeHome home={...} feedback={api.feedback} customChrome />` when your routes own `<Tabs>` / `<Stack>` chrome so you never get a duplicate HTML header.
   - **NEVER** hand-roll a `<nav>` bottom tab bar out of HTML buttons on iOS or Android.

2. **Headers, back navigation, search, and sheets -> `<Stack>` + `<Stack.Header>` + `<Stack.Toolbar>`**:
   - Use `<Stack>` + `<Stack.Header>` (`<Stack.Header.Title large>`) + `<Stack.Toolbar>` + `presentation: 'formSheet'` (or `Dialog` / `Sheet` from `@disposabl/kit/client/ui`).
   - **NEVER** draw fake web `<header>` bars on iOS or Android when `<Stack.Header>` applies.

3. **Compose from `@disposabl/kit/client/ui` first (auto-native UI kit)**:
   - Import cohesive, token-themed, auto-native components from `@disposabl/kit/client/ui` before writing custom CSS:
     - **Layout & surfaces**: `Screen`, `HScroll`, `Section`, `Card`, `GlassCard`, `GroupedList`, `Separator`
     - **Actions & selection**: `Button` (`iOS.Button` glass / `Android.Button` M3 / `macOS.Button`), `Segmented` (`iOS.Picker` / `Android.SingleChoiceSegmentedButtonRow` / `macOS.SegmentedControl`), `FilterChips` (`iOS.Button` glass capsule / `Android.FilterChip` / `macOS.Button`), `ActionMenu` (`UIMenu` / `PopupMenu` / `NSMenu`), `Select` (SwiftUI menu `Picker` / `macOS.PopUpButton`), `Tabs` (`UISegmentedControl` / Material `TabLayout`)
     - **Lists & forms**: `ListRow`, `SwitchRow` (`macOS.Toggle` / native `Switch`), `Field`, `Input`, `TextArea`, `SearchField`
     - **Data & feedback**: `Badge`, `Avatar`, `Metric`, `Banner`, `EmptyState`, `Skeleton`, `Disclosure`
     - **Overlays**: `Dialog`, `Sheet`, `AlertDialog`
   - All kit components automatically inherit `--app-*` semantic tokens from `apps/app/components/theme.css`.

4. **Platform-specific screens & surfaces (`*.ios.tsx`, `*.android.tsx`, `*.macos.tsx`, `*.web.tsx`)**:
   - **iOS (`*.ios.tsx`)**: `import { iOS } from 'one/ios'` (`iOS.GlassEffect`, `iOS.GlassEffectContainer`, `iOS.Form`, `iOS.Section`, `iOS.LabeledContent`, `iOS.Toggle`, `iOS.Picker`, `iOS.Button`, `iOS.SwipeActions`, `iOS.NavigationStack`). Wrap non-SwiftUI content inside SwiftUI containers with `iOS.Slot`.
   - **Android (`*.android.tsx`)**: `import { Android } from 'one/android'` (`Android.MaterialTheme`, `Android.Card`, `Android.ListItem`, `Android.FilterChip`, `Android.ExtendedFloatingActionButton`, `Android.HorizontalFloatingToolbar`, `Android.Color`).
   - **macOS (`*.macos.tsx` + `routes/_desktop.ts` + `routes/_commands.ts`)**: `import { macOS } from 'one/macos'` (`macOS.Button`, `macOS.SegmentedControl`, `macOS.PopUpButton`, `macOS.Toggle`), `UI.Glass` (`NSGlassEffectView`), native menu-bar commands.
   - **Web (`*.web.tsx`)**: Semantic responsive HTML/CSS and browser-only globals (`window`, `document`, `navigator`).

## Design Craft Floor (Anti-Slop Rules)

- **Pick the surface mode**: `Operate`/`Read` (apps, tools, dashboards, docs) demand calm restraint and native conventions; `Persuade`/`Experience` (landing, pricing, showcases) earn expressive hierarchy while keeping the same craft floor.
- **Hard bans**: NEVER sandwich headings/cards between an ALL-CAPS eyebrow above AND a muted explanatory paragraph below; no nested bordered cards (use `GroupedList` with hairline dividers); no one-sided colored accent bars; no gradient text or decorative glow halos; no emoji-as-icons; no `backdrop-filter`, `-webkit-*`, `appearance`, or `title=` in shared files.
- **Numerical discipline**: 4px spacing grid, nested radii (`inner = outer - padding`), weights `400 / 500 / 600` (`700` only for hero display), monochrome icons, 1 semantic accent, `tabular-nums` on every number/metric, >=44pt touch targets.
- Always use `<Screen>` or `<UI.Scroll>` / `<UI.VirtualList>` for scrollable native views — bare `<div>`/`<main>` does not scroll on iOS or Android.
- Never import React Native components (`View`, `Text`, `Pressable`, `ScrollView`, `FlatList`, `StyleSheet`).

## Check every change

1. `one check` checks JSX, CSS, platform imports, and TypeScript across **all targets** (`web`, `ios`, `android`, `macos`). Fix every error before building.
2. `one test` runs `*.one.test.ts` suites.
3. `one verify` builds and audits the production web app in light and dark mode.
4. Hill-climb visually with `bun scripts/verify-proof.ts --sheet --routes "/,<changed>" --viewports mobile,desktop` and inspect real iOS/Android renders on Disposabl Canvas / simulators before shipping.
