import { cn, ToggleGroup, ToggleGroupItem, type HostProps } from '@disposabl/kit/client/ui'
import { hapticSelection } from '../../lib/native'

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
      className={cn(
        'w-full max-w-full gap-0.5 overflow-x-auto border border-border sm:gap-1',
        className,
      )}
      style={style}
    >
      {options.map((opt) => (
        <ToggleGroupItem
          key={opt.value}
          value={opt.value}
          size="sm"
          className="flex-1 whitespace-nowrap px-1.5 text-[11px] text-muted-foreground data-[pressed]:bg-card data-[pressed]:text-foreground data-[pressed]:shadow-xs sm:px-3 sm:text-xs"
        >
          {opt.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
