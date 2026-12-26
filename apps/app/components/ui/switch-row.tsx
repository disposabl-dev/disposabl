import { hapticSelection } from '../../lib/native'
import type { HostProps } from '../../lib/utils'
import { ListRow } from './grouped-list'
import { Switch } from './switch'

export interface SwitchRowProps {
  title: string
  subtitle?: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
  style?: HostProps<'div'>['style']
}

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
        <Switch
          checked={checked}
          disabled={disabled}
          aria-label={title}
          onCheckedChange={(next) => {
            hapticSelection()
            onCheckedChange(next)
          }}
        />
      }
    />
  )
}
