import { cn, type HostProps } from '../../lib/utils'

export function Skeleton({ className, ...props }: HostProps<'div'>) {
  return <div className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />
}
