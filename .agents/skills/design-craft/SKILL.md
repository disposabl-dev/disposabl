---
name: design-craft
description: Design and polish clean, platform-native Disposabl UIs across Web, iOS (Liquid Glass), Android (Material 3), and macOS (AppKit) using @disposabl/kit/client/ui, surface-mode direction, and a strict anti-slop craft floor. Use before designing, building, redesigning, or critiquing any screen, component, marketing page, form, empty state, or modal.
---

# Disposabl Design Craft (One 3.15+ Native + Web)

> Principles distilled and adapted for One 3.15+ cross-platform native/web apps from [impeccable](https://github.com/pbakaus/impeccable) (Apache-2.0) and [unslop](https://github.com/heydamir/unslop) (CC BY 4.0).

Build interfaces that feel authored by a dedicated product design team — calm, native to each OS, zero AI-generated visual clichés, and zero wasted copy.

## 1. Choose the Surface Mode First

Scale ambition to the **surface**, not the product (see `references/surface-modes.md`):

- **Operate** (apps, dashboards, settings, tools, forms, mobile & Mac apps): Clarity, speed, scanability, and strict OS-native conventions lead. Restraint is the flex.
- **Read** (docs, changelogs, articles, guides): Reading rhythm, 60–75ch measure, crisp hierarchy, zero decorative chrome.
- **Persuade** (landing pages, pricing, onboarding): Clear point of view, strong typographic contrast, real product visuals, generous breathing room, decisive primary CTA.
- **Experience** (3D games, galleries, showcases): The artifact fills the frame; HUD and chrome recede to <=15% of the screen.

## 2. Compose From `@disposabl/kit/client/ui` & Native Chrome First

Do **not** invent custom HTML buttons, segmented bars, filter pills, dropdowns, stacked bordered cards, or fake mobile headers/tab bars.

- **Navigation chrome**: Always use One’s `<Tabs>` (`routes/(tabs)/_layout.tsx` with SF Symbols on iOS / Material icons on Android) and `<Stack>` + `<Stack.Header>` + `<Stack.Toolbar>` (with `<NativeHome customChrome />`).
- **Auto-native UI kit**: Import from `@disposabl/kit/client/ui` (see `references/ui-kit.md` for exact props). One import gives unslop-styled Web controls **and** automatic SwiftUI Liquid Glass (`one/ios`), Material 3 Compose (`one/android`), and AppKit (`one/macos`) controls under the hood:
  - Surfaces & grouping: `Screen`, `HScroll`, `Section`, `Card`, `GlassCard`, `GroupedList`, `Separator`
  - Actions & pickers: `Button`, `Segmented`, `FilterChips`, `ActionMenu`, `Select`, `Tabs`
  - Lists & forms: `ListRow`, `SwitchRow`, `Field`, `Input`, `TextArea`, `SearchField`
  - Feedback & data: `Badge`, `Avatar`, `Metric`, `Banner`, `EmptyState`, `Skeleton`, `Disclosure`
  - Overlays: `Dialog`, `Sheet`, `AlertDialog`
- **Theme from `apps/app/components/theme.css`**: Customize `--app-accent`, `--app-background`, `--app-surface`, and `--app-radius` once in `theme.css` using `light-dark()`. Every kit component inherits them automatically.

## 3. Craft Floor (Hard Bans + Numerical Rules)

### Hard Bans (Never Ship These)
- **No eyebrow + subtitle sandwiches**: Never stack an ALL-CAPS kicker above every heading/card AND a muted coaching paragraph below it. Delete the kicker; let clear titles and icons speak.
- **No nested bordered cards**: Never put bordered cards inside bordered cards, or stacked bordered `ListRow`s when `<GroupedList>` with 1px inset hairlines belongs.
- **No one-sided colored accent bars**: Never put a thick colored left border on a card or banner. Use `<Banner>` (full hairline border + subtle tint + leading icon).
- **No AI surface tropes**: No gradient text, zero-offset neon/glow halos, hard offset shadows, decorative sparklines/progress rings standing in for real content, emoji/Unicode glyphs standing in for icons, or monospace used as a "techy" costume outside code/data.
- **No generic icon-card grids as default page structure**: Vary layout rhythm to match the content (grouped lists, split panes, hairline tables, real product previews).
- **No banned CSS/HTML in shared files**: Never use `backdrop-filter` (use `<GlassCard>` / `UI.Glass`), `-webkit-*`, `appearance`, `scroll-behavior`, `font-smoothing`, `loading="lazy"`, or HTML `title=` (use `aria-label`).

### Numerical & Visual Discipline
- **4px spacing grid**: Use `4, 8, 12, 16, 20, 24, 32, 48` px. Tight inside groups (`4–8px`), generous between sections (`20–32px`), more space above a heading than below it.
- **Nested border-radius math**: `innerRadius = outerRadius - padding` (e.g., `16px` card + `12–16px` padding → `8–12px` controls; `12px` segmented track + `3px` padding → `9px` items).
- **Restrained typography**: Use weights `400`, `500`, `600` across product UI (reserve `700` for hero display headlines only). Tight tracking (`-0.02em` to `-0.03em`) on headings only. Mandatory `font-variant-numeric: tabular-nums` on every counter, price, date, timer, and metric.
- **Color & contrast**: Monochrome icons + 1 semantic accent (`--app-accent`) + semantic tones (`success`, `warning`, `danger`) reserved strictly for real status. Body text >=4.5:1 contrast, large text >=3:1. On desktop/web dark mode, use stepped dark surfaces (`#0b0c0f` canvas, `#13151a` card, `#1c1f26` elevated) rather than flat `#000` or muddy blue-gray; on mobile OLED screens, pure `#000` canvas with `#111113` grouped surfaces feels native.
- **Copy & touch budget**: <=2 words per tab/pill/chip; 1 crisp title line + optional short subtitle per row; >=44pt touch targets (48dp on Android); >=35% open breathing room; zero clipped text or 2-line wrapped badges.

## 4. Visual Hill-Climb Verification

Never trust code alone. After building or polishing any screen:
1. Run `one check` (verifies `web`, `ios`, `android`, and `macos` portability and types).
2. Capture a multi-viewport light+dark contact sheet of the exact routes you touched:
   ```sh
   bun scripts/verify-proof.ts --sheet --routes "/,<changed-route>" --viewports mobile,desktop
   ```
3. Inspect `.verify/sheet.png` and `.verify/hillclimb.json` via `read_file`. Fix every overflow, clipping, contrast, alignment, or visual-weight issue and re-run `--sheet` until clean.
4. For mobile changes, verify on real native renders via `disposabl-canvas` (see `disposabl-canvas` skill) or simulators — never assume a passing Chromium check means iOS/Android/macOS look native.
