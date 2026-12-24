import { macOS } from 'one/macos'
import { hapticSelection } from './haptic'
import type { SelectProps } from './types'

export function Select<T extends string>({
  value,
  options,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  style,
}: SelectProps<T>) {
  if (options.length === 0) return null
  const idx = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  )

  return (
    <macOS.PopUpButton
      labels={options.map((opt) => opt.label)}
      selectedIndex={idx}
      disabled={Boolean(disabled)}
      accessibilityLabel={ariaLabel}
      onChange={(event) => {
        const picked = options[event.selectedIndex]
        if (picked && !picked.disabled && picked.value !== value) {
          hapticSelection()
          onChange(picked.value)
        }
      }}
      style={style as never}
    />
  )
}
