import './ui.css'
import {
  Button as UiButton,
  Dialog as UiDialog,
  Input as UiInput,
  Sheet as UiSheet,
  Spinner,
  Switch,
  TextArea as UiTextArea,
} from 'one/ui'
import type { CSSProperties, ReactNode } from 'react'
import { hapticSelection } from './haptic'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')
type Base = { className?: string; style?: CSSProperties }
type TextInputProps = Base & {
  value: string
  onValueChange: (next: string) => void
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
}

export interface ButtonProps extends Base {
  children: ReactNode
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  loading?: boolean
  haptic?: boolean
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
    <UiButton
      disabled={disabled || loading}
      aria-label={ariaLabel}
      className={cx('dsui-btn', `dsui-btn-${variant}`, size !== 'md' && `dsui-btn-${size}`, className)}
      style={style}
      onClick={() => {
        if (haptic) hapticSelection()
        onClick?.()
      }}
    >
      {loading ? <Spinner /> : null}
      {children}
    </UiButton>
  )
}

export function Card({ children, className, style }: Base & { children: ReactNode }) {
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
}: Base & { title?: string; action?: ReactNode; children: ReactNode }) {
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
}: Base & {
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
}: Base & { children: ReactNode; tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }) {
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
}: Base & {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
  'aria-label'?: string
}) {
  return (
    <div className={cx('dsui-segmented', className)} role="group" aria-label={ariaLabel} style={style}>
      {options.map((opt) => (
        <UiButton
          key={opt.value}
          className="dsui-segmented-item"
          aria-pressed={value === opt.value}
          onClick={() => {
            if (value !== opt.value) {
              hapticSelection()
              onChange(opt.value)
            }
          }}
        >
          {opt.label}
        </UiButton>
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
      <UiDialog.Viewport className="dsui-overlay-viewport">
        <UiDialog.Backdrop className="dsui-overlay-backdrop" />
        <UiDialog.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UiDialog.Title className="dsui-overlay-title">{title}</UiDialog.Title>
            <UiDialog.Close className="dsui-btn dsui-btn-ghost dsui-btn-sm" aria-label="Close">
              Close
            </UiDialog.Close>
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
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
}) {
  return (
    <UiSheet.Root open={open} onOpenChange={onOpenChange}>
      <UiSheet.Viewport className="dsui-overlay-viewport">
        <UiSheet.Popup className="dsui-overlay-popup" aria-label={title}>
          <div className="dsui-overlay-head">
            <UiSheet.Title className="dsui-overlay-title">{title}</UiSheet.Title>
            <UiSheet.Close className="dsui-btn dsui-btn-ghost dsui-btn-sm" aria-label="Close">
              Close
            </UiSheet.Close>
          </div>
          {open ? children : null}
        </UiSheet.Popup>
      </UiSheet.Viewport>
    </UiSheet.Root>
  )
}
