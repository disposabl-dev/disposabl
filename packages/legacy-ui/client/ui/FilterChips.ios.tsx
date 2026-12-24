import { iOS } from 'one/ios'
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
          <iOS.Button
            key={opt.value}
            label={opt.label}
            systemImage={(opt.systemImage ?? '') as never}
            accessibilityLabel={opt.label}
            onPress={() => {
              if (opt.disabled) return
              hapticSelection()
              onChange(opt.value)
            }}
            swiftStyle={{
              buttonStyle: active ? 'glassProminent' : 'glass',
              controlSize: 'small',
              buttonBorderShape: 'capsule',
              disabled: Boolean(opt.disabled),
            }}
          />
        )
      })}
    </HScroll>
  )
}
