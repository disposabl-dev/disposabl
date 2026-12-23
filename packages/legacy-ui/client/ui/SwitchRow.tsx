import { Switch } from 'one/ui'
import { hapticSelection } from './haptic'
import { ListRow } from './Primitives'
import type { SwitchRowProps } from './types'

export function SwitchRow({
  title,
  subtitle,
  checked,
  onCheckedChange,
  disabled,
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
        <Switch.Root
          checked={checked}
          disabled={disabled}
          aria-label={title}
          onCheckedChange={(next) => {
            hapticSelection()
            onCheckedChange(next)
          }}
        >
          <Switch.Thumb />
        </Switch.Root>
      }
    />
  )
}
