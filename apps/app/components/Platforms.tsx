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
} as const

export function PlatformIcons({ selected }: { selected: readonly string[] }) {
  return (
    <span
      className="platform-icons"
      aria-label={platforms
        .filter((p) => selected.includes(p))
        .map((p) => platformNames[p])
        .join(', ')}
    >
      {platforms.map((platform) => (
        <span key={platform} className={selected.includes(platform) ? 'included' : 'omitted'}>
          <Icon name={platform} size={18} />
        </span>
      ))}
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
  const label =
    selected.length === platforms.length
      ? 'All platforms'
      : selected.length === 1
        ? 'Web'
        : selected.length + ' platforms'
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
          <PlatformIcons selected={selected} />
        </span>
        <Icon name="down" size={14} />
      </Menu.Trigger>
      <Menu.Popup className="platform-dropdown" side="bottom" align="start">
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
                onChange(platforms.filter((p) => (p === platform ? include : selected.includes(p))))
              }}
            >
              <Menu.ItemIcon ios={{ name: symbols[platform] }}>
                <Icon name={platform} />
              </Menu.ItemIcon>
              {name}
              {platform === 'web' && (
                <Menu.ItemSubtitle className="platform-note">Included</Menu.ItemSubtitle>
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
