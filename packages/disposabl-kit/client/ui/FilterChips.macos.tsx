import { macOS } from 'one/macos'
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
          <macOS.Button
            key={opt.value}
            title={opt.label}
            systemImage={opt.systemImage}
            disabled={Boolean(opt.disabled)}
            bordered
            prominent={active}
            bezelStyle="glass"
            borderShape="capsule"
            accessibilityLabel={opt.label}
            onPress={() => {
              if (opt.disabled) return
              hapticSelection()
              onChange(opt.value)
            }}
          />
        )
      })}
    </HScroll>
  )
}
