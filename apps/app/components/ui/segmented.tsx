import { hapticSelection } from '../../lib/native'
import { cn, type HostProps } from '../../lib/utils'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
}

export interface SegmentedProps<T extends string = string> {
  value: T
  options: ReadonlyArray<SegmentedOption<T>>
  onChange: (value: T) => void
  'aria-label'?: string
  className?: string
  style?: HostProps<'div'>['style']
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  'aria-label': ariaLabel = 'Options',
  className,
  style,
}: SegmentedProps<T>) {
  if (options.length === 0) return null

  return (
    <ToggleGroup
      value={[value]}
      onValueChange={(next) => {
        const picked = next[0]
        if (typeof picked === 'string' && picked !== value) {
          hapticSelection()
          onChange(picked as T)
        }
      }}
      aria-label={ariaLabel}
      className={cn('w-full border border-border', className)}
      style={style}
    >
      {options.map((opt) => (
        <ToggleGroupItem
          key={opt.value}
          value={opt.value}
          size="sm"
          className="flex-1 text-muted-foreground data-[pressed]:bg-card data-[pressed]:text-foreground data-[pressed]:shadow-xs"
        >
          {opt.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
