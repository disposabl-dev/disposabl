import './ui.css'
import { Select as UiSelect } from 'one/ui'
import { hapticSelection } from './haptic'
import type { SelectProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

/**
 * Cross-platform native select picker:
 * SwiftUI menu Picker on iOS, AppKit NSPopUpButton on macOS,
 * native picker / adaptive sheet on Android & Web.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  disabled,
  'aria-label': ariaLabel,
  className,
  style,
}: SelectProps<T>) {
  const items = options.map((opt) => ({ value: opt.value, label: opt.label }))

  return (
    <UiSelect.Root
      presentation="adaptive"
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string' && next !== value) {
          hapticSelection()
          onChange(next as T)
        }
      }}
    >
      <UiSelect.Trigger
        className={cx('dsui-select-trigger', className)}
        style={style}
        aria-label={ariaLabel}
      >
        <UiSelect.Value placeholder={placeholder} />
        <UiSelect.Icon className="dsui-select-icon">▾</UiSelect.Icon>
      </UiSelect.Trigger>
      <UiSelect.Popup className="dsui-select-popup" sideOffset={6}>
        <UiSelect.List>
          {options.map((opt) => (
            <UiSelect.Item
              key={opt.value}
              value={opt.value}
              label={opt.label}
              disabled={opt.disabled}
              className="dsui-select-item"
            >
              <UiSelect.ItemText>{opt.label}</UiSelect.ItemText>
              <UiSelect.ItemIndicator>✓</UiSelect.ItemIndicator>
            </UiSelect.Item>
          ))}
        </UiSelect.List>
      </UiSelect.Popup>
    </UiSelect.Root>
  )
}
