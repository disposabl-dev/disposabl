import { Progress as OneProgress } from 'one/ui'
import type { ComponentProps } from 'react'
import { partClassName } from '../../lib/utils'

const IS_IOS = process.env.ONE_PLATFORM === 'ios'

export type ProgressProps = ComponentProps<typeof OneProgress.Root>

export function Progress({ className, children, ...props }: ProgressProps) {
  return (
    <OneProgress.Root
      className={partClassName('flex w-full flex-col gap-1.5', className)}
      {...props}
    >
      {children ?? (
        <ProgressTrack>
          <ProgressIndicator />
        </ProgressTrack>
      )}
    </OneProgress.Root>
  )
}

export function ProgressTrack({ className, ...props }: ComponentProps<typeof OneProgress.Track>) {
  if (IS_IOS) {
    return (
      <OneProgress.Track
        className={partClassName(
          'relative flex w-full items-center data-[indeterminate]:min-h-5',
          className,
        )}
        {...props}
      />
    )
  }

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
  if (IS_IOS) {
    return <OneProgress.Indicator className={className} {...props} />
  }

  return (
    <OneProgress.Indicator
      className={partClassName(
        'h-full rounded-full bg-primary transition-[width] duration-200 ease-out data-[indeterminate]:w-1/3 data-[indeterminate]:animate-progress-indeterminate motion-reduce:animate-none motion-reduce:transition-none',
        className,
      )}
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
