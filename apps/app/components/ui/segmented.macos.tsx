import { macOS } from 'one/macos'
import { hapticSelection } from '../../lib/native'
import type { SegmentedProps } from './segmented'

export type { SegmentedOption, SegmentedProps } from './segmented'

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel = 'Options',
  style,
}: SegmentedProps<T>) {
  if (options.length === 0) return null
  const idx = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  )

  return (
    <macOS.SegmentedControl
      labels={options.map((opt) => opt.label)}
      selectedIndex={idx}
      controlRole="valueSelection"
      distribution="fillEqually"
      accessibilityLabel={ariaLabel}
      onChange={(event) => {
        const picked = options[event.selectedIndex]
        if (picked && picked.value !== value) {
          hapticSelection()
          onChange(picked.value)
        }
      }}
      style={{ width: '100%', ...(style as Record<string, unknown>) } as never}
    />
  )
}
