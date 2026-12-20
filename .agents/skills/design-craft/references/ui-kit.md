# `@disposabl/kit/client/ui` — Auto-Native Component Reference

Import everything from `@disposabl/kit/client/ui`. All components automatically inherit `--app-*` tokens from `apps/app/components/theme.css` and resolve to native SwiftUI (`one/ios`), Material 3 Compose (`one/android`), AppKit (`one/macos`), or accessible Web (`one/ui`).

## Layout & Surfaces

- **`Screen`**: `{ scroll?: boolean; maxWidth?: number; padding?: number; style?; contentStyle?; children }` — Wraps content in native `UI.Scroll` with safe-area insets. Set `scroll={false}` for full-bleed canvases/games.
- **`HScroll`**: `{ gap?: number; style?; children }` — Horizontal native scroll rail (`showsHorizontalScrollIndicator={false}`).
- **`Section`**: `{ title?: string; action?: ReactNode; footer?: string; children }` — Clean titled group with optional trailing action and quiet footer note.
- **`Card`**: `{ children; className?; style? }` — Stepped surface card (`16px` radius, hairline border, `16px` padding). Never nest `Card` inside `Card`.
- **`GlassCard`**: `{ variant?: 'regular' | 'clear'; interactive?: boolean; tint?: string; children }` — Native `UI.Glass` (SwiftUI Liquid Glass on iOS, `NSGlassEffectView` on macOS, Material 3 `surfaceContainer` on Android).
- **`GroupedList`**: `{ insetDividers?: boolean; children }` — Renders child `ListRow` / `SwitchRow` items inside one rounded hairline surface with crisp inset dividers (Apple HIG / Linear settings list).
- **`Separator`**: `{ orientation?: 'horizontal' | 'vertical'; inset?: boolean }` — 1px hairline divider.

## Actions & Selection (Auto-Native)

- **`Button`**: `{ label?: string; children?: ReactNode; variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'; size?: 'sm' | 'md' | 'lg'; systemImage?: string; androidIcon?: string; disabled?; loading?; onClick? }`
  - iOS: `iOS.Button` (`glassProminent` / `glass` / `plain`), Android: Material 3 `Android.Button`, macOS: `macOS.Button` (`glass`), Web: `UI.Button`.
  - Pass `label` + `systemImage` (SF Symbol) / `androidIcon` (Material icon) so native platforms render pure native controls.
- **`Segmented`**: `{ value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; 'aria-label'? }`
  - iOS: `iOS.Picker` (`segmented`), Android: `Android.SingleChoiceSegmentedButtonRow`, macOS: `macOS.SegmentedControl`.
- **`FilterChips`**: `{ options: { value: T; label: string; systemImage?: string; disabled?: boolean }[]; value: T | T[]; onChange: (v: T) => void }`
  - iOS: `iOS.Button` glass capsule row, Android: `Android.FilterChip` row, macOS: `macOS.Button` capsule row, Web: pill chip strip inside `HScroll`.
- **`ActionMenu`**: `{ trigger: ReactNode; items: ActionMenuItem[]; side?; align?; 'aria-label'? }`
  - `ActionMenuItem`: `{ id, label, subtitle?, destructive?, disabled?, checked?, onSelect }` or `{ kind: 'separator' }`.
  - Native `UIMenu` (iOS), `NSMenu` (macOS), `PopupMenu` (Android), adaptive popover/sheet (Web). Ideal for icon-triggered dropdowns and row overflow menus.
- **`Select`**: `{ value: T; options: { value: T; label: string; disabled?: boolean }[]; onChange: (v: T) => void; placeholder?; disabled?; 'aria-label'? }`
  - macOS: `macOS.PopUpButton`, iOS: SwiftUI menu `Picker`, Android/Web: adaptive `UI.Select`.
- **`Tabs`**: `{ value: T; items: { value: T; label: string; count?: number; disabled?: boolean; content?: ReactNode }[]; onChange: (v: T) => void }`
  - In-page tabs (use router `<Tabs>` for bottom screen navigation). iOS: `UISegmentedControl`, Android: Material `TabLayout`, Web: hairline underline tabs.

## Lists & Forms

- **`ListRow`**: `{ title: ReactNode; subtitle?: ReactNode; leading?: ReactNode; trailing?: ReactNode; chevron?: boolean; onClick?: () => void }` — Automatically drops its outer border/radius when placed inside `<GroupedList>`.
- **`SwitchRow`**: `{ title: string; subtitle?: string; checked: boolean; onCheckedChange: (next: boolean) => void; disabled? }` — `macOS.Toggle` on macOS, native `UI.Switch` on iOS/Android/Web.
- **`Field`**: `{ label?: string; hint?: string; error?: string; children }`
- **`Input`** / **`TextArea`**: `{ value: string; onValueChange: (next: string) => void; placeholder?; disabled?; 'aria-label'? }`
- **`SearchField`**: `{ value: string; onValueChange: (next: string) => void; placeholder?; disabled?; 'aria-label'? }` — Leading search icon + accessible clear button.

## Data Display & Feedback

- **`Badge`**: `{ tone?: 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger'; children }`
- **`Avatar`**: `{ src?: string | null; name: string; size?: 'sm' | 'md' | 'lg' }`
- **`Metric`**: `{ label: string; value: ReactNode; delta?: string; tone?: UiTone; hint?: string }` — Tabular-nums metric without bloated card chrome.
- **`Banner`**: `{ title: string; description?: string; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; icon?: ReactNode; action?: ReactNode }` — Full hairline border + soft tint (no one-sided bar).
- **`EmptyState`**: `{ icon?: ReactNode; title: string; description?: string; action?: ReactNode }`
- **`Skeleton`**: `{ width?: number | string; height?: number | string; radius?: number | string }`
- **`Disclosure`**: `{ items: { value: string; title: string; content: ReactNode }[]; multiple?: boolean; defaultValue?: string[] }`

## Overlays (Auto-Native)

- **`Dialog`**: `{ open; onOpenChange; title; description?; presentation?: 'adaptive' | 'card' | 'sheet' | 'cover'; children }`
- **`Sheet`**: `{ open; onOpenChange; title; snapPoints?: number[]; children }`
- **`AlertDialog`**: `{ open; onOpenChange; title; description?; confirmLabel?; cancelLabel?; destructive?; loading?; onConfirm }` — Native system confirmation alert/action sheet.

## Quick Composition Example

```tsx
import {
  ActionMenu,
  Badge,
  Button,
  FilterChips,
  GroupedList,
  ListRow,
  Screen,
  SearchField,
  Section,
  SwitchRow,
} from '@disposabl/kit/client/ui'
```
