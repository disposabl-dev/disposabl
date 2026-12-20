import { Android } from 'one/android'
import { hapticSelection } from './haptic'
import { HScroll } from './Screen'
import type { FilterChipsProps } from './types'

function isSelected<T extends string>(value: T | ReadonlyArray<T>, candidate: T): boolean {
  return Array.isArray(value) ? value.includes(candidate) : value === candidate
}

export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  style,
}: FilterChipsProps<T>) {
  if (options.length === 0) return null
  return (
    <HScroll gap={8} style={style}>
      {options.map((opt) => {
        const active = isSelected(value, opt.value)
        return (
          <Android.FilterChip
            key={opt.value}
            selected={active}
            enabled={!opt.disabled}
            accessibilityLabel={opt.label}
            onClick={() => {
              if (opt.disabled) return
              hapticSelection()
              onChange(opt.value)
            }}
          >
            <Android.FilterChip.Label>
              <Android.Text text={opt.label} maxLines={1} />
            </Android.FilterChip.Label>
          </Android.FilterChip>
        )
      })}
    </HScroll>
  )
}
