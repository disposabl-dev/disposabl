import { Menu as M } from 'one/ui'
import { useState, type ReactNode } from 'react'
import { hapticSelection } from '../../lib/native'
import type { PlatformKey } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { Glyph, PlatformIcon } from './Icons'

const PLATFORMS = {
  web: ['Web', 'globe'],
  ios: ['iOS', 'iphone'],
  android: ['Android', 'iphone.gen3'],
  macos: ['Mac', 'laptopcomputer'],
  mcp: ['MCP', 'puzzlepiece.extension'],
  api: ['API', 'curlybraces'],
  cli: ['CLI', 'terminal'],
  sdk: ['SDK', 'shippingbox'],
  'claude-plugin': ['Claude', 'cpu'],
  'codex-plugin': ['Codex', 'chevron.left.forwardslash.chevron.right'],
} as const satisfies Record<PlatformKey, readonly [string, string]>
type Sym = (typeof PLATFORMS)[PlatformKey][1] | 'wrench.and.screwdriver' | 'square.grid.2x2'
type Opt = { key: PlatformKey; label: string }
type Align = 'start' | 'center' | 'end'

export const PLATFORM_LABELS = Object.fromEntries(
  (Object.keys(PLATFORMS) as PlatformKey[]).map((k) => [k, PLATFORMS[k][0]]),
) as Record<PlatformKey, string>
const toOpts = (ks: readonly PlatformKey[]) =>
  ks.map((key) => ({ key, label: PLATFORM_LABELS[key] }))
export const CORE_PLATFORM_OPTIONS = toOpts(['web', 'ios', 'android', 'macos'])
export const DEV_PLATFORM_OPTIONS = toOpts([
  'mcp',
  'api',
  'cli',
  'sdk',
  'claude-plugin',
  'codex-plugin',
])
const DEV_KEYS = new Set<PlatformKey>(DEV_PLATFORM_OPTIONS.map((o) => o.key))

const TRIGGER =
  'inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-2 text-muted-foreground select-none transition-colors duration-150 ease-out hover:border-input hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:opacity-80 disabled:opacity-40 motion-reduce:transition-none sm:min-h-9'
export const MENU_CLS = {
  popup:
    'z-[70] min-w-[200px] rounded-xl border border-input bg-popover p-1 text-popover-foreground shadow-md outline-none',
  item: 'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-popover-foreground outline-none select-none hover:bg-accent data-[highlighted]:bg-accent',
  sep: 'mx-2 my-1 h-px bg-border',
  label: 'px-2 py-1 text-xs font-medium text-muted-foreground',
} as const
const CHK = <Glyph name="check" size={14} />

const row = (icon: ReactNode, ios: Sym, label: string, tail?: ReactNode) => (
  <>
    <M.ItemIcon ios={{ name: ios }}>{icon}</M.ItemIcon>
    <span className="flex-1">{label}</span>
    {tail}
  </>
)
const icons = (keys: readonly PlatformKey[], size = 15) => (
  <span className="inline-flex items-center gap-1.5" aria-hidden="true">
    {keys.map((k) => (
      <PlatformIcon key={k} platform={k} size={size} />
    ))}
  </span>
)

const Dropdown = (p: {
  trig: ReactNode
  aria: string
  cls?: string
  active?: boolean
  align?: Align
  side?: 'top' | 'bottom'
  children: ReactNode
}) => (
  <M.Root>
    <M.Trigger
      className={cn(TRIGGER, p.cls)}
      aria-label={p.aria}
      data-active={p.active ? 'true' : undefined}
    >
      {p.trig}
      <Glyph name="chevron-down" size={12} color="var(--muted-foreground)" />
    </M.Trigger>
    <M.Popup align={p.align} side={p.side} sideOffset={8} className={MENU_CLS.popup}>
      {p.children}
    </M.Popup>
  </M.Root>
)

const list = (
  opts: readonly Opt[],
  sel?: readonly PlatformKey[],
  toggle?: (k: PlatformKey) => void,
) =>
  opts.map(({ key, label }) => {
    const icon = <PlatformIcon platform={key} size={15} />
    const ios = PLATFORMS[key][1]
    return toggle ? (
      <M.CheckboxItem
        key={key}
        className={MENU_CLS.item}
        checked={sel!.includes(key)}
        closeOnClick={false}
        onCheckedChange={() => toggle(key)}
      >
        {row(icon, ios, label, <M.CheckboxItemIndicator>{CHK}</M.CheckboxItemIndicator>)}
      </M.CheckboxItem>
    ) : (
      <M.RadioItem key={key} value={key} closeOnClick className={MENU_CLS.item}>
        {row(icon, ios, label, <M.RadioItemIndicator>{CHK}</M.RadioItemIndicator>)}
      </M.RadioItem>
    )
  })

export function PlatformTargetsDropdown({
  value,
  onChange,
  includeDev = true,
  align = 'start',
  side = 'bottom',
  ariaLabel = 'Target platforms',
  className,
}: {
  value: readonly PlatformKey[]
  onChange: (n: PlatformKey[]) => void
  includeDev?: boolean
  align?: Align
  side?: 'top' | 'bottom'
  ariaLabel?: string
  className?: string
}) {
  const [devOpen, setDevOpen] = useState(() => value.some((k) => DEV_KEYS.has(k)))
  const showDev = includeDev && (devOpen || value.some((k) => DEV_KEYS.has(k)))
  const toggle = (k: PlatformKey) => {
    hapticSelection()
    if (!value.includes(k)) onChange([...value, k])
    else if (value.length > 1) onChange(value.filter((x) => x !== k))
  }
  const extra = Math.max(0, value.length - 4)
  return (
    <Dropdown
      trig={
        <>
          {icons(value.slice(0, 4))}
          {extra > 0 ? (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">+{extra}</span>
          ) : null}
        </>
      }
      cls={className}
      align={align}
      side={side}
      aria={`${ariaLabel}: ${value.map((k) => PLATFORM_LABELS[k]).join(', ')}`}
    >
      <M.Group>{list(CORE_PLATFORM_OPTIONS, value, toggle)}</M.Group>
      {includeDev ? (
        <>
          <M.Separator className={MENU_CLS.sep} />
          <M.CheckboxItem
            className={MENU_CLS.item}
            aria-label="Developer platforms"
            checked={showDev}
            closeOnClick={false}
            onCheckedChange={() => {
              hapticSelection()
              setDevOpen(!showDev)
              if (showDev) {
                const core = value.filter((k) => !DEV_KEYS.has(k))
                onChange(core.length ? core : ['web'])
              }
            }}
          >
            {row(
              <PlatformIcon platform="cli" size={15} />,
              'wrench.and.screwdriver',
              'Developer',
              <span
                aria-hidden="true"
                className={cn(
                  'inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border p-0.5 transition-colors duration-150 motion-reduce:transition-none',
                  showDev
                    ? 'justify-end border-brand bg-brand'
                    : 'justify-start border-input bg-muted',
                )}
              >
                <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
              </span>,
            )}
          </M.CheckboxItem>
          {showDev ? <M.Group>{list(DEV_PLATFORM_OPTIONS, value, toggle)}</M.Group> : null}
        </>
      ) : null}
    </Dropdown>
  )
}

export function PlatformFilterDropdown({
  value,
  extraOptions = [],
  onChange,
  align = 'end',
}: {
  value: PlatformKey | 'all'
  extraOptions?: readonly Opt[]
  onChange: (n: PlatformKey | 'all') => void
  align?: Align
}) {
  const filtered = value !== 'all'
  const label = filtered ? PLATFORM_LABELS[value] : 'All platforms'
  return (
    <Dropdown
      trig={
        filtered ? (
          <>
            <PlatformIcon platform={value} size={15} />
            <span className="text-[13px] leading-none font-medium">{label}</span>
          </>
        ) : (
          icons(['web', 'ios', 'android'], 14)
        )
      }
      cls={filtered ? 'border-input bg-secondary text-foreground' : undefined}
      active={filtered}
      align={align}
      aria={`Filter by platform: ${label}`}
    >
      <M.RadioGroup
        value={value}
        onValueChange={(n) => {
          hapticSelection()
          onChange(n === 'all' ? 'all' : (n as PlatformKey))
        }}
      >
        <M.RadioItem value="all" closeOnClick className={MENU_CLS.item}>
          {row(
            <Glyph name="apps" size={15} />,
            'square.grid.2x2',
            'All platforms',
            <M.RadioItemIndicator>{CHK}</M.RadioItemIndicator>,
          )}
        </M.RadioItem>
        <M.Separator className={MENU_CLS.sep} />
        {list(CORE_PLATFORM_OPTIONS)}
        {extraOptions.length > 0 ? (
          <>
            <M.Separator className={MENU_CLS.sep} />
            <M.Group>
              <M.GroupLabel className={MENU_CLS.label}>Developer</M.GroupLabel>
              {list(extraOptions)}
            </M.Group>
          </>
        ) : null}
      </M.RadioGroup>
    </Dropdown>
  )
}
