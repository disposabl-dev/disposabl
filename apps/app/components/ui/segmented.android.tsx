import { Android } from 'one/android'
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

  return (
    <Android.SingleChoiceSegmentedButtonRow
      accessibilityLabel={ariaLabel}
      composeStyle={{ fillMaxWidth: true }}
      style={{ width: '100%', ...(style as Record<string, unknown>) } as never}
    >
      {options.map((opt) => (
        <Android.SegmentedButton
          key={opt.value}
          selected={value === opt.value}
          onClick={() => {
            if (value !== opt.value) {
              hapticSelection()
              onChange(opt.value)
            }
          }}
        >
          <Android.Text text={opt.label} maxLines={1} />
        </Android.SegmentedButton>
      ))}
    </Android.SingleChoiceSegmentedButtonRow>
  )
}
