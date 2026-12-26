import { Progress as OneProgress } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

export type ProgressProps = ComponentProps<typeof OneProgress.Root>

export function Progress({ className, children, ...props }: ProgressProps) {
  return (
    <OneProgress.Root
      className={partClassName('flex w-full flex-col gap-1.5', className)}
      {...props}
    >
      {children ?? (
        <OneProgress.Track className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
          <OneProgress.Indicator className="h-full rounded-full bg-primary transition-all" />
        </OneProgress.Track>
      )}
    </OneProgress.Root>
  )
}

export function ProgressTrack({ className, ...props }: ComponentProps<typeof OneProgress.Track>) {
  return (
    <OneProgress.Track
      className={partClassName(
        'relative h-2 w-full overflow-hidden rounded-full bg-muted',
        className,
      )}
      {...props}
    />
  )
}

export function ProgressIndicator({
  className,
  ...props
}: ComponentProps<typeof OneProgress.Indicator>) {
  return (
    <OneProgress.Indicator
      className={partClassName('h-full rounded-full bg-primary transition-all', className)}
      {...props}
    />
  )
}

export function ProgressLabel({ className, ...props }: ComponentProps<typeof OneProgress.Label>) {
  return (
    <OneProgress.Label
      className={partClassName('text-sm font-medium text-foreground', className)}
      {...props}
    />
  )
}

export function ProgressValue({ className, ...props }: ComponentProps<typeof OneProgress.Value>) {
  return (
    <OneProgress.Value
      className={partClassName('text-xs text-muted-foreground tabular-nums', className)}
      {...props}
    />
  )
}
