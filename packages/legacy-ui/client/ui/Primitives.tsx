import './ui.css'
import { One } from 'one'
import {
  Accordion as UiAccordion,
  AlertDialog as UiAlertDialog,
  Button as UiButton,
  Dialog as UiDialog,
  Glass as UiGlass,
  Input as UiInput,
  Sheet as UiSheet,
  TextArea as UiTextArea,
} from 'one/ui'
import { Children, createContext, Fragment, type ReactNode, useContext } from 'react'
import { Button } from './Button'
import { hapticSelection } from './haptic'
import { ModalClose } from './ModalClose'
import type {
  AlertDialogProps,
  BaseUiProps,
  DisclosureProps,
  GlassCardProps,
  UiTone,
} from './types'

export { ActionMenu } from './ActionMenu'
export { Button } from './Button'
export { FilterChips } from './FilterChips'
export { ModalClose } from './ModalClose'
export { Segmented } from './Segmented'
export { Select } from './Select'
export { SwitchRow } from './SwitchRow'
export { Tabs } from './Tabs'
export type {
  ActionMenuItem,
  ActionMenuProps,
  AlertDialogProps,
  ButtonProps,
  ChipOption,
  DisclosureItem,
  DisclosureProps,
  FilterChipsProps,
  GlassCardProps,
  SegmentedOption,
  SegmentedProps,
  SelectOption,
  SelectProps,
  SwitchRowProps,
  TabItem,
  TabsProps,
  UiTone,
} from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')
const GroupedListContext = createContext(false)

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
 * Material 3 surfaceContainer on Android, and subtle surface on Web.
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

export function Separator({
  orientation = 'horizontal',
  inset = false,
  className,
  style,
}: BaseUiProps & {
  orientation?: 'horizontal' | 'vertical'
  inset?: boolean
}) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cx(
        'dsui-sep',
        orientation === 'horizontal' ? 'dsui-sep-h' : 'dsui-sep-v',
        orientation === 'horizontal' && inset && 'dsui-sep-inset',
        className,
      )}
      style={style}
    />
  )
}

/**
 * Inset grouped list container (Apple HIG / Linear style):
 * Renders child ListRow / SwitchRow items inside one hairline rounded surface
 * separated by crisp inset hairlines — never double-bordered stacked cards.
 */
export function GroupedList({
  children,
  insetDividers = true,
  className,
  style,
}: BaseUiProps & {
  children: ReactNode
  insetDividers?: boolean
}) {
  const items = Children.toArray(children).filter(Boolean)
  return (
    <GroupedListContext.Provider value={true}>
      <div className={cx('dsui-grouped', className)} style={style}>
        {items.map((child, idx) => (
          <Fragment key={idx}>
            {idx > 0 ? <Separator inset={insetDividers} /> : null}
            {child}
          </Fragment>
        ))}
      </div>
    </GroupedListContext.Provider>
  )
}

export function Section({
  title,
  action,
  footer,
  children,
  className,
  style,
}: BaseUiProps & {
  title?: string
  action?: ReactNode
  footer?: string
  children: ReactNode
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
      {footer ? <p className="dsui-section-footer">{footer}</p> : null}
    </section>
  )
}

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  chevron = false,
  onClick,
  className,
  style,
}: BaseUiProps & {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  trailing?: ReactNode
  chevron?: boolean
  onClick?: () => void
}) {
  const insideGroup = useContext(GroupedListContext)
  const inner = (
    <>
      {leading}
      <div className="dsui-row-main">
        <span className="dsui-row-title">{title}</span>
        {subtitle ? <span className="dsui-row-sub">{subtitle}</span> : null}
      </div>
      {trailing || chevron ? (
        <span className="dsui-row-trailing">
          {trailing}
          {chevron ? (
            <span className="dsui-chevron" aria-hidden="true">
              ›
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  )
  const rowClass = cx('dsui-row', insideGroup && 'dsui-row-grouped', className)
  return onClick ? (
    <UiButton
      className={rowClass}
      style={style}
      onClick={() => {
        hapticSelection()
        onClick()
      }}
    >
      {inner}
    </UiButton>
  ) : (
    <div className={rowClass} style={style}>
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
  tone?: UiTone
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

export function SearchField({
  value,
  onValueChange,
  placeholder = 'Search',
  disabled,
  'aria-label': ariaLabel = 'Search',
  className,
  style,
}: TextInputProps) {
  return (
    <div className={cx('dsui-search', className)} style={style}>
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flexShrink: 0, opacity: 0.55 }}
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <UiInput
        value={value}
        onValueChange={onValueChange}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        className="dsui-search-input"
      />
      {value.length > 0 && !disabled ? (
        <UiButton
          className="dsui-search-clear"
          aria-label="Clear search"
          onClick={() => {
            hapticSelection()
            onValueChange('')
          }}
        >
          ×
        </UiButton>
      ) : null}
    </div>
  )
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase()
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase()
}

export function Avatar({
  src,
  name,
  size = 'md',
  className,
  style,
}: BaseUiProps & {
  src?: string | null
  name: string
  size?: 'sm' | 'md' | 'lg'
}) {
  return (
    <span
      className={cx('dsui-avatar', `dsui-avatar-${size}`, className)}
      style={style}
      aria-label={name}
    >
      {src ? (
        <img src={src} alt={name} className="dsui-avatar-img" />
      ) : (
        <span aria-hidden="true">{getInitials(name)}</span>
      )}
    </span>
  )
}

export function Metric({
  label,
  value,
  delta,
  tone = 'neutral',
  hint,
  className,
  style,
}: BaseUiProps & {
  label: string
  value: ReactNode
  delta?: string
  tone?: UiTone
  hint?: string
}) {
  return (
    <div className={cx('dsui-metric', className)} style={style}>
      <span className="dsui-metric-label">{label}</span>
      <div className="dsui-metric-row">
        <span className="dsui-metric-value">{value}</span>
        {delta ? <Badge tone={tone}>{delta}</Badge> : null}
      </div>
      {hint ? <span className="dsui-metric-hint">{hint}</span> : null}
    </div>
  )
}

export function Banner({
  title,
  description,
  tone = 'neutral',
  icon,
  action,
  className,
  style,
}: BaseUiProps & {
  title: string
  description?: string
  tone?: Exclude<UiTone, 'accent'>
  icon?: ReactNode
  action?: ReactNode
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cx('dsui-banner', tone !== 'neutral' && `dsui-banner-${tone}`, className)}
      style={style}
    >
      {icon}
      <div className="dsui-banner-body">
        <span className="dsui-banner-title">{title}</span>
        {description ? <span className="dsui-banner-desc">{description}</span> : null}
      </div>
      {action}
    </div>
  )
}

export function Skeleton({
  width = '100%',
  height = 16,
  radius,
  className,
  style,
}: BaseUiProps & {
  width?: number | string
  height?: number | string
  radius?: number | string
}) {
  return (
    <div
      aria-hidden="true"
      className={cx('dsui-skeleton', className)}
      style={{
        width,
        height,
        ...(radius !== undefined ? { borderRadius: radius } : {}),
        ...style,
      }}
    />
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  style,
}: BaseUiProps & {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className={cx('dsui-empty', className)} style={style}>
      {icon}
      <h3 className="dsui-empty-title">{title}</h3>
      {description ? <p className="dsui-empty-desc">{description}</p> : null}
      {action}
    </div>
  )
}

export function Disclosure({
  items,
  multiple = false,
  defaultValue,
  className,
  style,
}: DisclosureProps) {
  if (items.length === 0) return null
  return (
    <UiAccordion.Root
      multiple={multiple}
      defaultValue={defaultValue ? [...defaultValue] : undefined}
      className={cx('dsui-disclosure', className)}
      style={style}
    >
      {items.map((item, idx) => (
        <Fragment key={item.value}>
          {idx > 0 ? <Separator inset /> : null}
          <UiAccordion.Item value={item.value}>
            <UiAccordion.Header style={{ margin: 0 }}>
              <UiAccordion.Trigger className="dsui-disclosure-trigger">
                <span>{item.title}</span>
                <span className="dsui-chevron" aria-hidden="true">
                  ▾
                </span>
              </UiAccordion.Trigger>
            </UiAccordion.Header>
            <UiAccordion.Panel className="dsui-disclosure-panel">
              {item.content}
            </UiAccordion.Panel>
          </UiAccordion.Item>
        </Fragment>
      ))}
    </UiAccordion.Root>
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
  if (One.platform === 'ios' && !open) return null
  return (
    <UiDialog.Root open={open} onOpenChange={onOpenChange} presentation={presentation}>
      <UiDialog.Viewport
        className="dsui-overlay-viewport"
        nativeSheet={{ presentationDragIndicator: 'visible' }}
      >
        <UiDialog.Backdrop className="dsui-overlay-backdrop" />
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

export function AlertDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  loading = false,
  onConfirm,
}: AlertDialogProps) {
  return (
    <UiAlertDialog.Root open={open} onOpenChange={onOpenChange} presentation="adaptive">
      <UiAlertDialog.Viewport className="dsui-overlay-viewport">
        <UiAlertDialog.Backdrop className="dsui-overlay-backdrop" />
        <UiAlertDialog.Popup className="dsui-overlay-popup" aria-label={title}>
          <UiAlertDialog.Title className="dsui-overlay-title">{title}</UiAlertDialog.Title>
          {description ? (
            <UiAlertDialog.Description className="dsui-overlay-desc">
              {description}
            </UiAlertDialog.Description>
          ) : null}
          <div className="dsui-overlay-actions">
            <UiAlertDialog.Close cancel className="dsui-btn dsui-btn-secondary dsui-btn-sm">
              {cancelLabel}
            </UiAlertDialog.Close>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              size="sm"
              loading={loading}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </UiAlertDialog.Popup>
      </UiAlertDialog.Viewport>
    </UiAlertDialog.Root>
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
  if (One.platform === 'ios' && !open) return null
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
