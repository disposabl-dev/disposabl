import './ui.css'
import { Menu } from 'one/ui'
import { hapticSelection } from './haptic'
import type { ActionMenuProps } from './types'

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ')

/**
 * Cross-platform dropdown menu:
 * UIMenu on iOS, NSMenu on macOS, PopupMenu on Android,
 * and an accessible adaptive popover/sheet on Web.
 */
export function ActionMenu({
  trigger,
  items,
  align = 'end',
  side = 'bottom',
  'aria-label': ariaLabel,
  className,
  style,
}: ActionMenuProps) {
  return (
    <Menu.Root presentation="adaptive">
      <Menu.Trigger className={cx('dsui-menu-trigger', className)} style={style} aria-label={ariaLabel}>
        {trigger}
      </Menu.Trigger>
      <Menu.Popup className="dsui-menu-popup" side={side} align={align} sideOffset={6}>
        {items.map((item, idx) => {
          if (item.kind === 'separator') {
            return <Menu.Separator key={item.id ?? `sep-${idx}`} className="dsui-menu-sep" />
          }
          if (item.checked !== undefined) {
            return (
              <Menu.CheckboxItem
                key={item.id}
                checked={item.checked}
                disabled={item.disabled}
                className={cx('dsui-menu-item', item.destructive && 'dsui-menu-item-destructive')}
                onCheckedChange={() => {
                  hapticSelection()
                  item.onSelect()
                }}
              >
                <span>
                  {item.label}
                  {item.subtitle ? (
                    <Menu.ItemSubtitle className="dsui-menu-item-sub">{item.subtitle}</Menu.ItemSubtitle>
                  ) : null}
                </span>
                <Menu.CheckboxItemIndicator>✓</Menu.CheckboxItemIndicator>
              </Menu.CheckboxItem>
            )
          }
          return (
            <Menu.Item
              key={item.id}
              destructive={item.destructive}
              disabled={item.disabled}
              className={cx('dsui-menu-item', item.destructive && 'dsui-menu-item-destructive')}
              onClick={() => {
                hapticSelection()
                item.onSelect()
              }}
            >
              <span>
                {item.label}
                {item.subtitle ? (
                  <Menu.ItemSubtitle className="dsui-menu-item-sub">{item.subtitle}</Menu.ItemSubtitle>
                ) : null}
              </span>
            </Menu.Item>
          )
        })}
      </Menu.Popup>
    </Menu.Root>
  )
}
