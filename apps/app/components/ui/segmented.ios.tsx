import { iOS } from 'one/ios'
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
  const active = options.some((opt) => opt.value === value) ? value : options[0]!.value

  return (
    <iOS.Picker
      label={ariaLabel}
      selection={active}
      onSelectionChange={(next) => {
        if (next !== value) {
          hapticSelection()
          onChange(next as T)
        }
      }}
      accessibilityLabel={ariaLabel}
      swiftStyle={{ pickerStyle: 'segmented', maxWidth: Infinity }}
      style={{ width: '100%', ...(style as Record<string, unknown>) } as never}
    >
      {options.map((opt) => (
        <iOS.Text key={opt.value} text={opt.label} swiftStyle={{ tag: opt.value }} />
      ))}
    </iOS.Picker>
  )
}
