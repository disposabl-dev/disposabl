import { macOS } from 'one/macos'
import { hapticSelection } from './haptic'
import { ListRow } from './Primitives'
import type { SwitchRowProps } from './types'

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
