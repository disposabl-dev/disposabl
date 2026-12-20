import type { CSSProperties, ReactNode } from 'react'

export type BaseUiProps = {
  className?: string
  style?: CSSProperties
}

export type UiTone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger'

export interface ButtonProps extends BaseUiProps {
  children?: ReactNode
  /** Plain text label used by native iOS / Android / macOS controls (falls back to string children). */
  label?: string
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'md' | 'lg'
  /** Optional SF Symbol name on iOS & macOS (e.g. 'plus', 'square.and.pencil', 'checkmark'). */
  systemImage?: string
  /** Optional Material icon name on Android (e.g. 'add', 'edit', 'check'). */
  androidIcon?: string
  disabled?: boolean
  loading?: boolean
  haptic?: boolean
  'aria-label'?: string
  onClick?: () => void
}

export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
}

export interface SegmentedProps<T extends string = string> extends BaseUiProps {
  value: T
  options: ReadonlyArray<SegmentedOption<T>>
  onChange: (value: T) => void
  'aria-label'?: string
}

export interface ChipOption<T extends string = string> {
  value: T
  label: string
  /** Optional SF Symbol name on iOS & macOS. */
  systemImage?: string
  disabled?: boolean
}

export interface FilterChipsProps<T extends string = string> extends BaseUiProps {
  options: ReadonlyArray<ChipOption<T>>
  /** Active value(s). Pass a single value for single-select or an array for multi-select. */
  value: T | ReadonlyArray<T>
  onChange: (next: T) => void
  'aria-label'?: string
}

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  disabled?: boolean
}

export interface SelectProps<T extends string = string> extends BaseUiProps {
  value: T
  options: ReadonlyArray<SelectOption<T>>
  onChange: (value: T) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}

export type ActionMenuItem =
  | {
      kind?: 'item'
      id: string
      label: string
      subtitle?: string
      destructive?: boolean
      disabled?: boolean
      checked?: boolean
      onSelect: () => void
    }
  | {
      kind: 'separator'
      id?: string
    }

export interface ActionMenuProps extends BaseUiProps {
  trigger: ReactNode
  items: ReadonlyArray<ActionMenuItem>
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom' | 'left' | 'right'
  'aria-label'?: string
}

export interface TabItem<T extends string = string> {
  value: T
  label: string
  count?: number
  disabled?: boolean
  content?: ReactNode
}

export interface TabsProps<T extends string = string> extends BaseUiProps {
  value: T
  items: ReadonlyArray<TabItem<T>>
  onChange: (value: T) => void
  'aria-label'?: string
}

export interface SwitchRowProps extends BaseUiProps {
  title: string
  subtitle?: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}

export interface AlertDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
  loading?: boolean
  onConfirm: () => void
}

export interface DisclosureItem {
  value: string
  title: string
  content: ReactNode
}

export interface DisclosureProps extends BaseUiProps {
  items: ReadonlyArray<DisclosureItem>
  multiple?: boolean
  defaultValue?: ReadonlyArray<string>
}

export interface GlassCardProps extends BaseUiProps {
  children: ReactNode
  variant?: 'regular' | 'clear'
  interactive?: boolean
  tint?: string
}
