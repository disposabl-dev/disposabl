import { Radio as OneRadio, RadioGroup as OneRadioGroup } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type RadioGroupProps = ComponentProps<typeof OneRadioGroup>
export type RadioGroupItemProps = ComponentProps<typeof OneRadio.Root>

export function RadioGroup({ className, ...props }: RadioGroupProps) {
  return <OneRadioGroup className={partClassName('grid gap-2.5', className)} {...props} />
}

export function RadioGroupItem({ className, children, ...props }: RadioGroupItemProps) {
  return (
    <OneRadio.Root
      className={partClassName(
        'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-input bg-card text-primary transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[checked]:border-primary',
        className,
      )}
      {...props}
    >
      {children ?? (
        <OneRadio.Indicator className="flex items-center justify-center">
          <span className="h-2.5 w-2.5 rounded-full bg-primary" />
        </OneRadio.Indicator>
      )}
    </OneRadio.Root>
  )
}
