import { cn, type HostProps } from '../../lib/utils'

export function Avatar({ className, ...props }: HostProps<'span'>) {
  return (
    <span
      className={cn(
        'relative inline-flex h-10 w-10 shrink-0 overflow-hidden rounded-full bg-muted',
        className,
      )}
      {...props}
    />
  )
}

export function AvatarImage({ className, alt = '', ...props }: HostProps<'img'>) {
  return <img alt={alt} className={cn('h-full w-full object-cover', className)} {...props} />
}

export function AvatarFallback({ className, ...props }: HostProps<'span'>) {
  return (
    <span
      className={cn(
        'flex h-full w-full items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground select-none',
        className,
      )}
      {...props}
    />
  )
}
