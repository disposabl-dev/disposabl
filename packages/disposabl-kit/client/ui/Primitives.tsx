import './ui.css'
import {
  Button as UiButton,
  Dialog as UiDialog,
  Glass as UiGlass,
  Input as UiInput,
  Sheet as UiSheet,
  Switch,
  TextArea as UiTextArea,
} from 'one/ui'
import type { ReactNode } from 'react'
import { hapticSelection } from './haptic'
import { ModalClose } from './ModalClose'
import type { BaseUiProps, GlassCardProps } from './types'

export { Button } from './Button'
export { ModalClose } from './ModalClose'
export { Segmented } from './Segmented'
export type { ButtonProps, GlassCardProps, SegmentedOption, SegmentedProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')
type TextInputProps = BaseUiProps & {
  value: string
  onValueChange: (next: string) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}

/**
 * Cross-platform Liquid Glass / native material surface:
 * SwiftUI Liquid Glass on iOS 26+, NSGlassEffectView on macOS,
 * Material 3 surfaceContainer on Android, and frosted blur on Web.
 */
export function GlassCard({
  children,
  variant = 'regular',
  interactive,
  tint,
  className,
  style,
}: GlassCardProps) {
  return (
    <UiGlass
      variant={variant}
      interactive={interactive}
      tint={tint}
      className={cx('dsui-glass-card', className)}
      style={style}
    >
      {children}
    </UiGlass>
  )
}

export function Card({ children, className, style }: BaseUiProps & { children: ReactNode }) {
  return (
    <div className={cx('dsui-card', className)} style={style}>
      {children}
    </div>
  )
}

export function Section({
  title,
  action,
  children,
  className,
  style,
}: BaseUiProps & { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={cx('dsui-section', className)} style={style}>
      {title || action ? (
        <div className="dsui-section-head">
          {title ? <h2 className="dsui-section-title">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  )
}

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  onClick,
  className,
  style,
}: BaseUiProps & {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
}) {
  const inner = (
    <>
      {leading}
      <div className="dsui-row-main">
        <span className="dsui-row-title">{title}</span>
        {subtitle ? <span className="dsui-row-sub">{subtitle}</span> : null}
      </div>
      {trailing}
    </>
  )
  return onClick ? (
    <UiButton
      className={cx('dsui-row', className)}
      style={style}
      onClick={() => {
        hapticSelection()
        onClick()
      }}
    >
      {inner}
    </UiButton>
  ) : (
    <div className={cx('dsui-row', className)} style={style}>
      {inner}
    </div>
  )
}

export function Badge({
  children,
  tone = 'neutral',
  className,
  style,
}: BaseUiProps & {
  children: ReactNode
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
}) {
  return (
    <span className={cx('dsui-badge', `dsui-badge-${tone}`, className)} style={style}>
      {children}
    </span>
  )
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label?: string
  hint?: string
  error?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cx('dsui-field', className)}>
      {label ? <span className="dsui-field-label">{label}</span> : null}
      {children}
      {error ? (
        <span className="dsui-field-error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="dsui-field-hint">{hint}</span>
      ) : null}
    </div>
  )
}

export function Input({ className, ...props }: TextInputProps) {
  return <UiInput {...props} className={cx('dsui-input', className)} />
}

export function TextArea({ className, ...props }: TextInputProps) {
  return <UiTextArea {...props} className={cx('dsui-textarea', className)} />
}

export function SwitchRow({
  title,
  subtitle,
  checked,
  onCheckedChange,
  disabled,
}: {
  title: string
  subtitle?: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      trailing={
        <Switch.Root
          checked={checked}
          disabled={disabled}
          aria-label={title}
          onCheckedChange={(next) => {
            hapticSelection()
            onCheckedChange(next)
          }}
        >
          <Switch.Thumb />
        </Switch.Root>
      }
    />
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="dsui-empty">
      {icon}
      <h3 className="dsui-empty-title">{title}</h3>
      {description ? <p className="dsui-empty-desc">{description}</p> : null}
      {action}
    </div>
  )
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  presentation = 'adaptive',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children: ReactNode
  presentation?: 'card' | 'sheet' | 'cover' | 'adaptive'
}) {
  return (
    <UiDialog.Root open={open} onOpenChange={onOpenChange} presentation={presentation}>
      <UiDialog.Backdrop className="dsui-overlay-backdrop" />
      <UiDialog.Viewport
        className="dsui-overlay-viewport"
        nativeSheet={{ presentationDragIndicator: 'visible' }}
      >
        <UiDialog.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UiDialog.Title className="dsui-overlay-title">{title}</UiDialog.Title>
            <ModalClose onClose={() => onOpenChange(false)} />
          </div>
          {description ? (
            <UiDialog.Description className="dsui-overlay-desc">{description}</UiDialog.Description>
          ) : null}
          {open ? children : null}
        </UiDialog.Popup>
      </UiDialog.Viewport>
    </UiDialog.Root>
  )
}

export function Sheet({
  open,
  onOpenChange,
  title,
  snapPoints,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  snapPoints?: ReadonlyArray<number>
  children: ReactNode
}) {
  return (
    <UiSheet.Root
      open={open}
      onOpenChange={onOpenChange}
      snapPoints={snapPoints ? [...snapPoints] : undefined}
    >
      <UiSheet.Viewport className="dsui-overlay-viewport">
        <UiSheet.Backdrop className="dsui-overlay-backdrop" />
        <UiSheet.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UiSheet.Title className="dsui-overlay-title">{title}</UiSheet.Title>
            <ModalClose onClose={() => onOpenChange(false)} />
          </div>
          {open ? children : null}
        </UiSheet.Popup>
      </UiSheet.Viewport>
    </UiSheet.Root>
  )
}
