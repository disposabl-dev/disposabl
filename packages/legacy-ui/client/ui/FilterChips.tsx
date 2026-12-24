import './ui.css'
import { Button as UiButton } from 'one/ui'
import { hapticSelection } from './haptic'
import { HScroll } from './Screen'
import type { FilterChipsProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

function isSelected<T extends string>(value: T | ReadonlyArray<T>, candidate: T): boolean {
  return Array.isArray(value) ? value.includes(candidate) : value === candidate
}

export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel = 'Filters',
  className,
  style,
}: FilterChipsProps<T>) {
  if (options.length === 0) return null
  return (
    <HScroll gap={8} style={style}>
      <div className={cx('dsui-chips', className)} role="group" aria-label={ariaLabel} style={{ display: 'flex', flexDirection: 'row', gap: 8 }}>
        {options.map((opt) => {
          const active = isSelected(value, opt.value)
          return (
            <UiButton
              key={opt.value}
              className="dsui-chip"
              disabled={opt.disabled}
              aria-pressed={active}
              onClick={() => {
                hapticSelection()
                onChange(opt.value)
              }}
            >
              {opt.label}
            </UiButton>
          )
        })}
      </div>
    </HScroll>
  )
}
