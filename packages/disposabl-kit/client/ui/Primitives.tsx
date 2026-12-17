import './ui.css'
import { One } from 'one'
import * as UI from 'one/ui'
import type { CSSProperties, ReactNode } from 'react'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

export interface ButtonProps {
  children: ReactNode
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  loading?: boolean
  haptic?: boolean
  className?: string
  style?: CSSProperties
  'aria-label'?: string
  onClick?: () => void
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  disabled,
  loading,
  haptic = true,
  className,
  style,
  'aria-label': ariaLabel,
  onClick,
}: ButtonProps) {
  return (
    <UI.Button
      disabled={disabled || loading}
      aria-label={ariaLabel}
      className={cx(
        'dsui-btn',
        `dsui-btn-${variant}`,
        size !== 'md' && `dsui-btn-${size}`,
        className,
      )}
      style={style}
      onClick={() => {
        if (haptic) One.Haptics.selection()
        onClick?.()
      }}
    >
      {loading ? <UI.Spinner /> : null}
      {children}
    </UI.Button>
  )
}

export function Card({
  children,
  className,
  style,
}: {
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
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
}: {
  title?: string
  action?: ReactNode
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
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
}: {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
  className?: string
  style?: CSSProperties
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
  if (onClick) {
    return (
      <UI.Button
        className={cx('dsui-row', className)}
        style={style}
        onClick={() => {
          One.Haptics.selection()
          onClick()
        }}
      >
        {inner}
      </UI.Button>
    )
  }
  return (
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
}: {
  children: ReactNode
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  className?: string
  style?: CSSProperties
}) {
  return (
    <span className={cx('dsui-badge', `dsui-badge-${tone}`, className)} style={style}>
      {children}
    </span>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel = 'Options',
  className,
  style,
}: {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={cx('dsui-segmented', className)} role="group" aria-label={ariaLabel} style={style}>
      {options.map((opt) => (
        <UI.Button
          key={opt.value}
          className="dsui-segmented-item"
          aria-pressed={value === opt.value}
          onClick={() => {
            if (value !== opt.value) {
              One.Haptics.selection()
              onChange(opt.value)
            }
          }}
        >
          {opt.label}
        </UI.Button>
      ))}
    </div>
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

export function Input({
  value,
  onValueChange,
  placeholder,
  disabled,
  'aria-label': ariaLabel,
  className,
  style,
}: {
  value: string
  onValueChange: (next: string) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <UI.Input
      value={value}
      onValueChange={onValueChange}
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cx('dsui-input', className)}
      style={style}
    />
  )
}

export function TextArea({
  value,
  onValueChange,
  placeholder,
  disabled,
  'aria-label': ariaLabel,
  className,
  style,
}: {
  value: string
  onValueChange: (next: string) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}) {
  return (
    <UI.TextArea
      value={value}
      onValueChange={onValueChange}
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cx('dsui-textarea', className)}
      style={style}
    />
  )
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
        <UI.Switch.Root
          checked={checked}
          disabled={disabled}
          aria-label={title}
          onCheckedChange={(next) => {
            One.Haptics.selection()
            onCheckedChange(next)
          }}
        >
          <UI.Switch.Thumb />
        </UI.Switch.Root>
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
  if (!open) return null
  return (
    <UI.Dialog.Root open onOpenChange={onOpenChange} presentation={presentation}>
      <UI.Dialog.Backdrop className="dsui-overlay-backdrop" />
      <UI.Dialog.Viewport className="dsui-overlay-viewport">
        <UI.Dialog.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UI.Dialog.Title className="dsui-overlay-title">{title}</UI.Dialog.Title>
            <UI.Dialog.Close className="dsui-btn dsui-btn-ghost dsui-btn-sm" aria-label="Close">
              Close
            </UI.Dialog.Close>
          </div>
          {description ? (
            <UI.Dialog.Description className="dsui-overlay-desc">{description}</UI.Dialog.Description>
          ) : null}
          {children}
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}

export function Sheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
}) {
  if (!open) return null
  return (
    <UI.Sheet.Root open onOpenChange={onOpenChange}>
      <UI.Sheet.Viewport className="dsui-overlay-viewport">
        <UI.Sheet.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UI.Sheet.Title className="dsui-overlay-title">{title}</UI.Sheet.Title>
            <UI.Sheet.Close className="dsui-btn dsui-btn-ghost dsui-btn-sm" aria-label="Close">
              Close
            </UI.Sheet.Close>
          </div>
          {children}
        </UI.Sheet.Popup>
      </UI.Sheet.Viewport>
    </UI.Sheet.Root>
  )
}
