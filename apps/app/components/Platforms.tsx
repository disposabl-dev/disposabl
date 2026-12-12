import { Menu } from 'one/ui'
import { One } from 'one'
import { platformNames, platforms, type Platform } from '../lib/projects'
import { feedback } from '../lib/feedback'
import { Icon } from './Icon'

const symbols = {
  web: 'globe',
  ios: 'iphone',
  android: 'apps.iphone',
  macos: 'laptopcomputer',
  api: 'point.3.connected.trianglepath.dotted',
  mcp: 'link',
  cli: 'terminal',
  sdk: 'shippingbox',
  'claude-plugin': 'sun.max',
  'codex-plugin': 'chevron.left.forwardslash.chevron.right',
} as const

const notes: Partial<Record<Platform, string>> = {
  web: 'Included',
  cli: 'Uses API',
  sdk: 'Uses API',
  'claude-plugin': 'Uses MCP',
  'codex-plugin': 'Uses MCP',
}

export function PlatformIcons({
  selected,
  compact = false,
}: {
  selected: readonly string[]
  compact?: boolean
}) {
  const active = platforms.filter((p) => selected.includes(p))
  const visible = compact && active.length > 4 ? active.slice(0, 3) : active
  return (
    <span className="platform-icons" aria-label={active.map((p) => platformNames[p]).join(', ')}>
      {visible.map((platform) => (
        <Icon key={platform} name={platform} size={18} />
      ))}
      {compact && active.length === 1 && platformNames[active[0]]}
      {visible.length < active.length && <span>+{active.length - visible.length}</span>}
    </span>
  )
}

export function PlatformChoices({
  selected,
  onChange,
  onOpenChange,
  disabled,
}: {
  selected: Platform[]
  onChange: (value: Platform[]) => void
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
}) {
  const label = 'Platforms, ' + selected.map((p) => platformNames[p]).join(', ')
  return (
    <Menu.Root
      onOpenChange={(open) => {
        if (open) feedback('selection')
        onOpenChange?.(open)
      }}
    >
      <Menu.Trigger
        role="button"
        className="platform-picker"
        aria-label={label}
        disabled={disabled}
      >
        <span data-testid="platform-picker" className="trigger-icons">
          <PlatformIcons selected={selected} compact />
        </span>
        <Icon name="down" size={14} />
      </Menu.Trigger>
      <Menu.Popup className="platform-dropdown target-list" side="bottom" align="start">
        {platforms.map((platform) => {
          const checked = selected.includes(platform)
          const name = platformNames[platform]
          return (
            <Menu.CheckboxItem
              key={platform}
              className="platform-option"
              aria-label={name}
              label={name}
              checked={checked}
              closeOnClick={false}
              disabled={platform === 'web'}
              onCheckedChange={(include) => {
                feedback('selection')
                onChange(
                  platforms.filter(
                    (p) => p === 'web' || (p === platform ? include : selected.includes(p)),
                  ),
                )
              }}
            >
              <Menu.ItemIcon ios={{ name: symbols[platform] }}>
                <Icon name={platform} />
              </Menu.ItemIcon>
              {name}
              {notes[platform] && (
                <Menu.ItemSubtitle className="platform-note">{notes[platform]}</Menu.ItemSubtitle>
              )}
              {One.platform === 'web' && (
                <span className={checked ? 'platform-check checked' : 'platform-check'}>
                  {checked && <Icon name="check" size={14} />}
                </span>
              )}
            </Menu.CheckboxItem>
          )
        })}
      </Menu.Popup>
    </Menu.Root>
  )
}
