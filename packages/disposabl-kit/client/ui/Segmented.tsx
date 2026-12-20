import './ui.css'
import { Button as UiButton } from 'one/ui'
import { hapticSelection } from './haptic'
import type { SegmentedProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel = 'Options',
  className,
  style,
}: SegmentedProps<T>) {
  return (
    <div
      className={cx('dsui-segmented', className)}
      role="group"
      aria-label={ariaLabel}
      style={style}
    >
      {options.map((opt) => (
        <UiButton
          key={opt.value}
          className="dsui-segmented-item"
          aria-pressed={value === opt.value}
          onClick={() => {
            if (value !== opt.value) {
              hapticSelection()
              onChange(opt.value)
            }
          }}
        >
          {opt.label}
        </UiButton>
      ))}
    </div>
  )
}
