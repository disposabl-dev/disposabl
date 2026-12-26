import { DateField as OneDateField } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type DateFieldProps = ComponentProps<typeof OneDateField>

export function DateField({ className, ...props }: DateFieldProps) {
  return (
    <OneDateField
      className={partClassName(
        'flex min-h-10 w-full items-center rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-[invalid=true]:border-destructive',
        className,
      )}
      {...props}
    />
  )
}
