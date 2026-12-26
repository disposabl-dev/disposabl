import { macOS } from 'one/macos'
import { hapticSelection } from '../../lib/native'
import { ListRow } from './grouped-list'
import type { SwitchRowProps } from './switch-row'

export type { SwitchRowProps } from './switch-row'

export function SwitchRow({
  title,
  subtitle,
  checked,
  onCheckedChange,
  className,
  style,
}: SwitchRowProps) {
  return (
    <ListRow
      title={title}
      subtitle={subtitle}
      className={className}
      style={style}
      trailing={
        <macOS.Toggle
          label=""
          isOn={checked}
          accessibilityLabel={title}
          onIsOnChange={(event) => {
            hapticSelection()
            onCheckedChange(event.isOn)
          }}
        />
      }
    />
  )
}
