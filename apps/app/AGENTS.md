# One app (Platform-Native Disposabl App)

This app is built with **One 3.14+**: one React project that ships **true platform-native apps** on iOS (UIKit + SwiftUI Liquid Glass), Android (Material 3 + Jetpack Compose), macOS (AppKit + `NSGlassEffectView`), and the Web.

## Read the docs in this project

One's documentation is in `.one/docs/`. Start with `.one/docs/README.md`, `.one/docs/guides-ios-ui-liquid-glass.md`, `.one/docs/guides-android-native.md`, `.one/docs/guides-desktop-native.md`, `.one/docs/components-Tabs.md`, and `.one/docs/components-Stack.md`. One 3 is not React Native or Expo — look an API up in `.one/docs/` before using it.

## Ship True Native Chrome Per Platform (NEVER Fake HTML Bars on Mobile)

1. **Bottom tabs -> `<Tabs>` (`routes/(tabs)/_layout.tsx`)**:
   - Use One's `<Tabs>` + `<Tabs.Screen>` (`import { Tabs } from 'one'`). On iOS 26/27 this renders a real `UITabBarController` Liquid Glass floating tab bar; on Android it renders Material 3 bottom navigation.
   - Pass real SF Symbols on iOS via `tabBarIcon: { type: 'sfSymbol', name: 'house' }`, and vector icon components on Android/Web.
   - Use `<NativeHome home={...} feedback={api.feedback} customChrome />` when your routes own `<Tabs>` / `<Stack>` chrome so you never get a duplicate HTML header.
   - **NEVER** hand-roll a `<nav>` bottom tab bar out of HTML buttons on iOS or Android.
2. **Headers, back navigation, search, and sheets -> `<Stack>` + `<Stack.Header>` + `<Stack.Toolbar>`**:
   - Use `<Stack>` + `<Stack.Header>` (`<Stack.Header.Title large>`) + `<Stack.Toolbar>` + `presentation: 'formSheet'` (or `UI.Dialog presentation="adaptive"` / `UI.Sheet`) for native navigation bars, toolbars, and sheets.
   - **NEVER** draw fake web `<header>` bars on iOS or Android when `<Stack.Header>` applies.
3. **One cross-platform API that renders real native controls**:
   - Start from `@disposabl/kit/client/ui` (`Button`, `Segmented`, `GlassCard`, `Screen`, `HScroll`, `SwitchRow`, `Dialog`, `Sheet`, `Input`, `TextArea`) and `one/ui` (`UI.Glass`, `UI.Blur`, `UI.EdgeFade`, `UI.Tabs`, `UI.Menu`, `UI.ContextMenu`, `UI.Select`, `UI.Switch`, `UI.Slider`, `UI.DateField`, `UI.Progress`, `UI.Spinner`, `UI.Scroll`, `UI.VirtualList`).
   - `@disposabl/kit/client/ui` resolves platform files automatically: `Button` renders SwiftUI Liquid Glass `iOS.Button`, Material 3 `Android.Button`, AppKit `macOS.Button`, and accessible Web buttons; `Segmented` renders `iOS.Picker` (`segmented`), Material 3 `Android.SingleChoiceSegmentedButtonRow`, and `macOS.SegmentedControl`; `GlassCard` wraps `UI.Glass`.
4. **Platform-specific screens & surfaces (`*.ios.tsx`, `*.android.tsx`, `*.macos.tsx`, `*.web.tsx`)**:
   - **iOS (`*.ios.tsx`)**: Use `import { iOS } from 'one/ios'` for SwiftUI `iOS.GlassEffect`, `iOS.GlassEffectContainer`, `iOS.Form`, `iOS.Section`, `iOS.LabeledContent`, `iOS.Toggle`, `iOS.Picker`, `iOS.Button`, `iOS.SwipeActions`, and `iOS.NavigationStack`.
   - **Android (`*.android.tsx`)**: Use `import { Android } from 'one/android'` for Material 3 Compose (`Android.MaterialTheme`, `Android.Card`, `Android.ListItem`, `Android.FilterChip`, `Android.ExtendedFloatingActionButton`, `Android.HorizontalFloatingToolbar`, `Android.Color`).
   - **macOS (`*.macos.tsx` + `routes/_desktop.ts` + `routes/_commands.ts`)**: Use `import { macOS } from 'one/macos'` (`macOS.Button`, `macOS.SegmentedControl`, `macOS.PopUpButton`, `macOS.Toggle`), `UI.Glass` (`NSGlassEffectView`), and native menu-bar commands.
   - **Web (`*.web.tsx`)**: Semantic responsive HTML/CSS and browser-only globals (`window`, `document`, `navigator`).

## Design Quality (Anti-Slop Rule)

- **Ban the super-text / sub-text sandwich**: NEVER stack an ALL-CAPS eyebrow above AND a muted explanatory paragraph below every heading, card, or list row.
- Let typography, native grouped lists, hairline dividers, SF Symbols / Material icons, and tabular numerals carry hierarchy. Keep copy crisp, scannable, and human-first.
- Always use `<UI.Scroll>` or `<UI.VirtualList>` (or `<Screen>` from `@disposabl/kit/client/ui`) for scrollable native views — bare `<div>`/`<main>` does not scroll on iOS or Android.
- Never import React Native components (`View`, `Text`, `Pressable`, `ScrollView`, `FlatList`, `StyleSheet`).

## Check every change

1. `one check` checks JSX, CSS, platform imports, and TypeScript across **all targets** (`web`, `ios`, `android`, `macos`). Fix every error before building.
2. `one test` runs `*.one.test.ts` suites.
3. `one verify` builds and audits the production web app in light and dark mode.
4. Always visually inspect **real iOS Simulator & Android Emulator screenshots** (not only web Chromium) so native tabs, Liquid Glass, Material 3, and typography are verified for real.
