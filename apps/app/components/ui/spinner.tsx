import { Spinner as OneSpinner } from 'one/ui'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/utils'

export type SpinnerProps = ComponentProps<typeof OneSpinner> & {
  className?: string
}

export function Spinner({ className, ...props }: SpinnerProps) {
  return (
    <span
      className={cn('inline-flex items-center justify-center text-muted-foreground', className)}
    >
      <OneSpinner {...props} />
    </span>
  )
}
