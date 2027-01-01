import { platform } from 'one'
import { Button as OneButton, Input as OneInput } from 'one/ui'
import type { ComponentProps, ReactNode } from 'react'
import { cn, partClassName } from '@disposabl/kit/client/ui/utils'
import { Glyph, type GlyphName } from '../design/Icons'

const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border font-medium whitespace-nowrap transition-opacity duration-150 ease-out motion-reduce:transition-none select-none active:opacity-80 disabled:active:opacity-50 data-[disabled]:active:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[disabled]:opacity-50'
const BTN_VAR = {
  default: 'border-transparent bg-primary text-primary-foreground hover:opacity-90',
  secondary: 'border-transparent bg-secondary text-secondary-foreground hover:opacity-90',
  outline: 'border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground',
  ghost:
    'border-transparent bg-transparent text-foreground hover:bg-accent hover:text-accent-foreground',
  destructive: 'border-transparent bg-destructive text-destructive-foreground hover:opacity-90',
} as const
const BTN_SIZE = {
  default: 'min-h-11 px-4 py-2 text-sm sm:min-h-10',
  sm: 'min-h-11 rounded-md px-3 text-xs sm:min-h-9',
  lg: 'min-h-12 rounded-lg px-6 text-base sm:min-h-11',
  icon: 'h-11 w-11 p-0 sm:h-8 sm:w-8',
} as const
const INPUT_BASE =
  'flex min-h-11 sm:min-h-10 w-full rounded-lg border border-input bg-card px-3 py-2 text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50'

export const INPUT_CLS =
  'min-h-11 sm:min-h-10 w-full rounded-lg border border-input bg-card px-2.5 py-2 font-mono text-base sm:text-xs leading-snug text-foreground placeholder:text-muted-foreground focus:border-foreground focus:outline-none disabled:opacity-50'
export const BRAND_BTN = 'border-transparent bg-brand text-brand-foreground hover:opacity-90'
export const radioDotCls = (on: boolean) =>
  cn(
    'h-[18px] w-[18px] shrink-0 rounded-full',
    on ? 'border-[5px] border-brand' : 'border-[1.5px] border-muted-foreground/60',
  )

type ActionProps = Omit<ComponentProps<typeof OneButton>, 'size' | 'className'> & {
  variant?: keyof typeof BTN_VAR
  size?: keyof typeof BTN_SIZE
  className?: string
  danger?: boolean
  brand?: boolean
  compact?: boolean
  icon?: GlyphName
  endIcon?: GlyphName
  iconSize?: number
}
export const ActionBtn = ({
  variant = 'outline',
  size = 'sm',
  danger,
  brand,
  compact,
  icon,
  endIcon,
  iconSize = 13.5,
  className,
  children,
  ...rest
}: ActionProps) => (
  <OneButton
    className={partClassName(
      cn(
        BTN_BASE,
        BTN_VAR[brand ? 'default' : variant],
        BTN_SIZE[size],
        size === 'sm' && compact && 'sm:min-h-8',
        danger && variant !== 'destructive' && 'text-destructive',
        brand && BRAND_BTN,
      ),
      className,
    )}
    {...rest}
  >
    {icon ? <Glyph name={icon} size={iconSize} /> : null}
    {children}
    {endIcon ? <Glyph name={endIcon} size={iconSize} /> : null}
  </OneButton>
)

type IconBtnProps = {
  icon: GlyphName
  size?: number
  label: string
  danger?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
}
export const IconBtn = ({
  icon,
  size = 14,
  label,
  danger,
  disabled,
  className,
  onClick,
}: IconBtnProps) => (
  <OneButton
    aria-label={label}
    disabled={disabled}
    onClick={onClick}
    className={partClassName(
      cn(
        BTN_BASE,
        BTN_VAR.ghost,
        BTN_SIZE.icon,
        danger
          ? 'text-destructive hover:text-destructive'
          : 'text-muted-foreground hover:text-foreground',
      ),
      className,
    )}
  >
    <Glyph name={icon} size={size} />
    {platform === 'web' ? <span className="sr-only">{label}</span> : null}
  </OneButton>
)

export const ErrorText = ({ error }: { error?: string | null }) =>
  error ? (
    <span role="alert" className="text-xs leading-snug text-destructive">
      {error}
    </span>
  ) : null

const DOT = {
  emerald: 'bg-success',
  amber: 'bg-warning',
  blue: 'bg-info',
  error: 'bg-destructive',
  neutral: 'bg-muted-foreground',
} as const
export const StatusDot = ({ tone, label }: { tone: keyof typeof DOT; label?: string }) => (
  <span
    className={`h-2 w-2 shrink-0 rounded-full ${DOT[tone]}`}
    aria-label={label}
    aria-hidden={!label || undefined}
  />
)

const ALERT = {
  error: 'border-destructive/30 bg-destructive/10 text-destructive',
  done: 'border-transparent bg-success/12 text-success',
  muted: 'border-border bg-muted text-muted-foreground',
} as const
export const AlertBox = ({
  tone = 'error',
  role,
  className,
  children,
}: {
  tone?: keyof typeof ALERT
  role?: 'alert' | 'status'
  className?: string
  children: ReactNode
}) => (
  <div
    role={role ?? (tone === 'error' ? 'alert' : 'status')}
    className={cn(
      'flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2.5 text-xs leading-snug',
      ALERT[tone],
      className,
    )}
  >
    {children}
  </div>
)

type MetaProps = {
  title: ReactNode
  sub?: ReactNode
  mono?: boolean
  titleCls?: string
  subCls?: string
}
export const MetaStack = ({ title, sub, mono, titleCls, subCls }: MetaProps) => (
  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
    <span
      className={cn(
        'text-sm leading-snug font-medium text-foreground',
        mono && 'truncate font-mono',
        titleCls,
      )}
    >
      {title}
    </span>
    {sub ? (
      <span
        className={cn(
          'text-xs leading-snug break-words text-muted-foreground',
          mono && 'font-mono tabular-nums',
          subCls,
        )}
      >
        {sub}
      </span>
    ) : null}
  </div>
)

type SearchProps = {
  value: string
  onChange: (v: string) => void
  placeholder: string
  ariaLabel: string
  iconSize?: number
  className?: string
  inputCls?: string
  clearCls?: string
  renderInput?: (a: { value: string; onChange: (v: string) => void }) => ReactNode
  trailing?: ReactNode
}
const SEARCH_INP =
  'min-h-11 sm:min-h-9 w-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 py-0 text-base sm:text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none'
export const SearchBox = (p: SearchProps) => (
  <div
    className={cn(
      'box-border flex items-center gap-2 rounded-lg border border-input bg-card px-3',
      p.className,
    )}
  >
    <Glyph name="search" size={p.iconSize ?? 15} color="var(--muted-foreground)" />
    {p.renderInput ? (
      p.renderInput({ value: p.value, onChange: p.onChange })
    ) : (
      <OneInput
        type="search"
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
        autoCapitalize="none"
        value={p.value}
        onValueChange={p.onChange}
        className={partClassName(SEARCH_INP, p.inputCls)}
      />
    )}
    {p.value ? (
      <IconBtn
        icon="close"
        label="Clear search"
        className={p.clearCls ?? 'h-7 w-7 sm:h-7 sm:w-7'}
        onClick={() => p.onChange('')}
      />
    ) : (
      p.trailing
    )}
  </div>
)

export const ChipGroup = <T extends string>(p: {
  options: ReadonlyArray<readonly [T, string]>
  value: T
  onChange: (v: T) => void
  className?: string
}) => (
  <div className="flex items-center gap-1.5">
    {p.options.map(([v, lbl]) => (
      <OneButton
        key={v}
        aria-pressed={p.value === v}
        onClick={() => p.onChange(v)}
        className={partClassName(
          cn(
            BTN_BASE,
            p.value === v ? BTN_VAR.default : BTN_VAR.outline,
            'min-h-11 rounded-full px-2.5 text-xs sm:min-h-8',
            p.value !== v && 'text-muted-foreground',
          ),
          p.className,
        )}
      >
        {lbl}
      </OneButton>
    ))}
  </div>
)

type FieldProps = {
  label: string
  value?: string
  onChange?: (v: string) => void
  placeholder?: string
  type?: 'text' | 'password'
  disabled?: boolean
  upper?: boolean
}
export const TextField = (p: FieldProps) => (
  <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
    <span>{p.label}</span>
    <OneInput
      type={p.type ?? 'text'}
      className={partClassName(INPUT_BASE, INPUT_CLS)}
      placeholder={p.placeholder}
      autoCapitalize={p.upper ? 'characters' : 'none'}
      disabled={p.disabled}
      value={p.value}
      onValueChange={
        p.onChange ? (v: string) => p.onChange!(p.upper ? v.toUpperCase() : v) : undefined
      }
    />
  </label>
)

export const SettingGroup = ({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) => (
  <div
    className={cn(
      'flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-card',
      className,
    )}
  >
    {children}
  </div>
)

export const SettingSection = ({ label, children }: { label: string; children: ReactNode }) => (
  <section className="flex flex-col gap-2">
    <span className="text-xs font-medium text-muted-foreground">{label}</span>
    <SettingGroup>{children}</SettingGroup>
  </section>
)

type RowProps = {
  icon?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  mono?: boolean
  trailing?: ReactNode
  children?: ReactNode
}
export function SettingRow(p: RowProps) {
  const row = (
    <div className="flex min-h-[54px] flex-wrap items-center justify-between gap-x-3 gap-y-2.5 px-3.5 py-3">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {p.icon}
        <MetaStack title={p.title} sub={p.subtitle} mono={p.mono} />
      </div>
      {p.trailing ? <div className="flex shrink-0 items-center gap-1.5">{p.trailing}</div> : null}
    </div>
  )
  return p.children ? (
    <div className="flex flex-col">
      {row}
      <div className="flex flex-col gap-3 border-t border-border bg-muted p-3.5">{p.children}</div>
    </div>
  ) : (
    row
  )
}

export const CopyRow = (p: {
  label?: string
  value: string
  copyLabel?: string
  onCopy: (v: string, l: string) => void
}) => (
  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2">
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      {p.label ? (
        <span className="text-xs font-medium text-muted-foreground">{p.label}</span>
      ) : null}
      <span className="truncate font-mono text-xs text-foreground">{p.value}</span>
    </div>
    <IconBtn
      icon="copy"
      label={p.copyLabel ?? `Copy ${p.label ?? 'value'}`}
      onClick={() => p.onCopy(p.value, p.label ? `${p.label} copied` : 'Copied')}
    />
  </div>
)
