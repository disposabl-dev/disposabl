import { DateField as OneDateField } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

const IS_IOS = process.env.ONE_PLATFORM === 'ios'

export type DateFieldProps = ComponentProps<typeof OneDateField>

export function DateField({ className, ...props }: DateFieldProps) {
  if (IS_IOS) {
    return (
      <OneDateField
        className={partClassName(
          'inline-flex min-h-11 items-center tabular-nums disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
        {...props}
      />
    )
  }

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
