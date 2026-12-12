import { platformNames, platforms, type Platform } from '../lib/projects'
import { Icon } from './Icon'

export function PlatformChoices({
  selected,
  onChange,
}: {
  selected: Platform[]
  onChange: (value: Platform[]) => void
}) {
  return (
    <div className="platforms">
      {platforms.map((platform) => {
        const checked = selected.includes(platform)
        return (
          <button
            type="button"
            className={checked ? 'choice checked' : 'choice'}
            key={platform}
            aria-label={platformNames[platform]}
            disabled={platform === 'web'}
            aria-pressed={checked}
            onClick={() =>
              onChange(checked ? selected.filter((p) => p !== platform) : [...selected, platform])
            }
          >
            <Icon name={platform} />
            {platformNames[platform]}
            {checked && <Icon name="check" size={14} />}
          </button>
        )
      })}
      <p className="caption">Web is included with every project.</p>
    </div>
  )
}
