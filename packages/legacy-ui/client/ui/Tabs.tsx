import './ui.css'
import { Tabs as UiTabs } from 'one/ui'
import { hapticSelection } from './haptic'
import type { TabsProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

/**
 * In-page content tabs:
 * Native UISegmentedControl on iOS, Material TabLayout on Android,
 * and hairline keyboard-navigable tabs on Web & Desktop.
 */
export function Tabs<T extends string>({
  value,
  items,
  onChange,
  'aria-label': ariaLabel,
  className,
  style,
}: TabsProps<T>) {
  if (items.length === 0) return null
  const hasPanels = items.some((item) => item.content !== undefined)

  return (
    <UiTabs.Root
      className={cx('dsui-tabs', className)}
      style={style}
      value={value}
      onValueChange={(next) => {
        if (next !== value) {
          hapticSelection()
          onChange(next as T)
        }
      }}
    >
      <UiTabs.List className="dsui-tabs-list" aria-label={ariaLabel}>
        {items.map((item) => (
          <UiTabs.Tab
            key={item.value}
            value={item.value}
            disabled={item.disabled}
            className="dsui-tab"
          >
            <span>{item.label}</span>
            {item.count !== undefined ? <span className="dsui-tab-count">{item.count}</span> : null}
          </UiTabs.Tab>
        ))}
        <UiTabs.Indicator />
      </UiTabs.List>
      {hasPanels
        ? items.map((item) => (
            <UiTabs.Panel key={item.value} value={item.value}>
              {item.content}
            </UiTabs.Panel>
          ))
        : null}
    </UiTabs.Root>
  )
}
