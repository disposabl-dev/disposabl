import type { CSSProperties, ReactNode } from 'react'

export type BaseUiProps = {
  className?: string
  style?: CSSProperties
}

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

export interface GlassCardProps extends BaseUiProps {
  children: ReactNode
  variant?: 'regular' | 'clear'
  interactive?: boolean
  tint?: string
}
