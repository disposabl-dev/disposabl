import { Menu } from 'one/ui'
import { useState } from 'react'
import { hapticSelection } from '../../lib/native'
import type { PlatformKey } from '../../lib/types'
import { Glyph, PlatformIcon } from './Icons'

export const CORE_PLATFORM_OPTIONS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'Mac' },
]

export const DEV_PLATFORM_OPTIONS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
  { key: 'claude-plugin', label: 'Claude' },
  { key: 'codex-plugin', label: 'Codex' },
]

const DEV_PLATFORM_KEY_SET = new Set<PlatformKey>(DEV_PLATFORM_OPTIONS.map((o) => o.key))

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'Mac',
  mcp: 'MCP',
  api: 'API',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

const IOS_SYMBOL_FOR_PLATFORM = {
  web: 'globe',
  ios: 'iphone',
  android: 'iphone.gen3',
  macos: 'laptopcomputer',
  mcp: 'puzzlepiece.extension',
  api: 'curlybraces',
  cli: 'terminal',
  sdk: 'shippingbox',
  'claude-plugin': 'cpu',
  'codex-plugin': 'chevron.left.forwardslash.chevron.right',
} as const

/**
 * Streamlined monochrome platform icon-cluster dropdown (multi-select).
 * Developer targets stay hidden behind a Developer switch (off by default)
 * and reveal as multi-select items when toggled on.
 */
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
  onChange: (next: PlatformKey[]) => void
  includeDev?: boolean
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom'
  ariaLabel?: string
  className?: string
}) {
  const [devEnabled, setDevEnabled] = useState(() =>
    value.some((key) => DEV_PLATFORM_KEY_SET.has(key)),
  )

  const toggle = (key: PlatformKey) => {
    hapticSelection()
    if (value.includes(key)) {
      if (value.length <= 1) return
      onChange(value.filter((item) => item !== key))
    } else {
      onChange([...value, key])
    }
  }

  const toggleDeveloper = () => {
    hapticSelection()
    setDevEnabled((prev) => {
      const next = !prev
      if (!next) {
        const remaining = value.filter((item) => !DEV_PLATFORM_KEY_SET.has(item))
        onChange(remaining.length > 0 ? remaining : ['web'])
      }
      return next
    })
  }

  const showDev = includeDev && (devEnabled || value.some((key) => DEV_PLATFORM_KEY_SET.has(key)))
  const visibleIcons = value.slice(0, 4)
  const overflowCount = Math.max(0, value.length - visibleIcons.length)
  const selectedNames = value.map((k) => PLATFORM_LABELS[k]).join(', ')

  return (
    <Menu.Root>
      <Menu.Trigger
        className={`ds-btn ds-platform-trigger${className ? ` ${className}` : ''}`}
        aria-label={`${ariaLabel}: ${selectedNames}`}
      >
        <span className="ds-platform-trigger-icons" aria-hidden="true">
          {visibleIcons.map((key) => (
            <PlatformIcon key={key} platform={key} size={15} monochrome />
          ))}
        </span>
        {overflowCount > 0 ? (
          <span className="ds-platform-trigger-more ds-tabular">+{overflowCount}</span>
        ) : null}
        <Glyph name="chevron-down" size={12} color="var(--ds-ink-muted)" />
      </Menu.Trigger>

      <Menu.Popup align={align} side={side} sideOffset={8} className="ds-menu-popup">
        <Menu.Group>
          {CORE_PLATFORM_OPTIONS.map((opt) => {
            const checked = value.includes(opt.key)
            return (
              <Menu.CheckboxItem
                key={opt.key}
                className="ds-menu-item"
                checked={checked}
                closeOnClick={false}
                onCheckedChange={() => toggle(opt.key)}
              >
                <Menu.ItemIcon ios={{ name: IOS_SYMBOL_FOR_PLATFORM[opt.key] }}>
                  <PlatformIcon platform={opt.key} size={15} monochrome />
                </Menu.ItemIcon>
                <span style={{ flex: 1 }}>{opt.label}</span>
                <Menu.CheckboxItemIndicator>
                  <Glyph name="check" size={14} color="var(--ds-ink)" />
                </Menu.CheckboxItemIndicator>
              </Menu.CheckboxItem>
            )
          })}
        </Menu.Group>

        {includeDev ? (
          <>
            <Menu.Separator className="ds-menu-sep" />
            <Menu.CheckboxItem
              className="ds-menu-item"
              aria-label="Developer platforms"
              checked={showDev}
              closeOnClick={false}
              onCheckedChange={toggleDeveloper}
            >
              <Menu.ItemIcon ios={{ name: 'wrench.and.screwdriver' }}>
                <PlatformIcon platform="cli" size={15} monochrome />
              </Menu.ItemIcon>
              <span style={{ flex: 1 }}>Developer</span>
              <span aria-hidden="true" className={`ds-dev-switch${showDev ? ' is-on' : ''}`}>
                <span className="ds-dev-switch-thumb" />
              </span>
            </Menu.CheckboxItem>

            {showDev ? (
              <Menu.Group>
                {DEV_PLATFORM_OPTIONS.map((opt) => {
                  const checked = value.includes(opt.key)
                  return (
                    <Menu.CheckboxItem
                      key={opt.key}
                      className="ds-menu-item"
                      checked={checked}
                      closeOnClick={false}
                      onCheckedChange={() => toggle(opt.key)}
                    >
                      <Menu.ItemIcon ios={{ name: IOS_SYMBOL_FOR_PLATFORM[opt.key] }}>
                        <PlatformIcon platform={opt.key} size={15} monochrome />
                      </Menu.ItemIcon>
                      <span style={{ flex: 1 }}>{opt.label}</span>
                      <Menu.CheckboxItemIndicator>
                        <Glyph name="check" size={14} color="var(--ds-ink)" />
                      </Menu.CheckboxItemIndicator>
                    </Menu.CheckboxItem>
                  )
                })}
              </Menu.Group>
            ) : null}
          </>
        ) : null}
      </Menu.Popup>
    </Menu.Root>
  )
}

/**
 * Compact icon-triggered platform filter dropdown (single-select).
 * Replaces the horizontal pill wall in AppsListView.
 */
export function PlatformFilterDropdown({
  value,
  extraOptions = [],
  onChange,
  align = 'end',
}: {
  value: PlatformKey | 'all'
  extraOptions?: ReadonlyArray<{ key: PlatformKey; label: string }>
  onChange: (next: PlatformKey | 'all') => void
  align?: 'start' | 'center' | 'end'
}) {
  const activeLabel = value === 'all' ? 'All platforms' : PLATFORM_LABELS[value]
  const isFiltered = value !== 'all'

  return (
    <Menu.Root>
      <Menu.Trigger
        className={`ds-btn ds-platform-trigger${isFiltered ? ' is-filtered' : ''}`}
        aria-label={`Filter by platform: ${activeLabel}`}
        data-active={isFiltered ? 'true' : undefined}
      >
        {isFiltered ? (
          <>
            <PlatformIcon platform={value} size={15} monochrome />
            <span className="ds-platform-trigger-label">{activeLabel}</span>
          </>
        ) : (
          <span className="ds-platform-trigger-icons" aria-hidden="true">
            <PlatformIcon platform="web" size={14} monochrome />
            <PlatformIcon platform="ios" size={14} monochrome />
            <PlatformIcon platform="android" size={14} monochrome />
          </span>
        )}
        <Glyph name="chevron-down" size={12} color="var(--ds-ink-muted)" />
      </Menu.Trigger>

      <Menu.Popup align={align} sideOffset={8} className="ds-menu-popup">
        <Menu.RadioGroup
          value={value}
          onValueChange={(next) => {
            hapticSelection()
            onChange(next === 'all' ? 'all' : (next as PlatformKey))
          }}
        >
          <Menu.RadioItem value="all" closeOnClick className="ds-menu-item">
            <Menu.ItemIcon ios={{ name: 'square.grid.2x2' }}>
              <Glyph name="apps" size={15} />
            </Menu.ItemIcon>
            <span style={{ flex: 1 }}>All platforms</span>
            <Menu.RadioItemIndicator>
              <Glyph name="check" size={14} color="var(--ds-ink)" />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>

          <Menu.Separator className="ds-menu-sep" />

          {CORE_PLATFORM_OPTIONS.map((opt) => (
            <Menu.RadioItem key={opt.key} value={opt.key} closeOnClick className="ds-menu-item">
              <Menu.ItemIcon ios={{ name: IOS_SYMBOL_FOR_PLATFORM[opt.key] }}>
                <PlatformIcon platform={opt.key} size={15} monochrome />
              </Menu.ItemIcon>
              <span style={{ flex: 1 }}>{opt.label}</span>
              <Menu.RadioItemIndicator>
                <Glyph name="check" size={14} color="var(--ds-ink)" />
              </Menu.RadioItemIndicator>
            </Menu.RadioItem>
          ))}

          {extraOptions.length > 0 ? (
            <>
              <Menu.Separator className="ds-menu-sep" />
              <Menu.Group>
                <Menu.GroupLabel className="ds-menu-group-label">Developer</Menu.GroupLabel>
                {extraOptions.map((opt) => (
                  <Menu.RadioItem
                    key={opt.key}
                    value={opt.key}
                    closeOnClick
                    className="ds-menu-item"
                  >
                    <Menu.ItemIcon ios={{ name: IOS_SYMBOL_FOR_PLATFORM[opt.key] }}>
                      <PlatformIcon platform={opt.key} size={15} monochrome />
                    </Menu.ItemIcon>
                    <span style={{ flex: 1 }}>{opt.label}</span>
                    <Menu.RadioItemIndicator>
                      <Glyph name="check" size={14} color="var(--ds-ink)" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.Group>
            </>
          ) : null}
        </Menu.RadioGroup>
      </Menu.Popup>
    </Menu.Root>
  )
}
